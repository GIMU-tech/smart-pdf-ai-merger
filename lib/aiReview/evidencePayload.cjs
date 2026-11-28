'use strict';

const crypto = require('node:crypto');
const { AiReviewError } = require('./errors.cjs');

const EVIDENCE_KINDS = Object.freeze([
  'native-text',
  'ocr-text',
  'numeric-value',
  'image-region',
  'shape-region',
  'pixel-region',
  'layout-region',
]);
const SAFE_ID = /^[A-Za-z][A-Za-z0-9._:-]{2,127}$/;

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((result, key) => {
      if (value[key] !== undefined) result[key] = canonicalize(value[key]);
      return result;
    }, {});
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AiReviewError('ai_review.invalid_input');
    return Object.is(value, -0) ? 0 : value;
  }
  return value;
}

function stableId(prefix, value) {
  if (!/^[a-z][a-z0-9_-]{1,15}$/.test(prefix)) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex')
    .slice(0, 24);
  return `${prefix}_${digest}`;
}

function normalizedText(value) {
  return String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function roundCoordinate(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new AiReviewError('ai_review.invalid_input');
  return Math.round(number * 1e6) / 1e6;
}

function normalizeBbox(bbox) {
  if (bbox === undefined || bbox === null) return undefined;
  if (!bbox || typeof bbox !== 'object' || Array.isArray(bbox)) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const normalized = {
    x: roundCoordinate(bbox.x),
    y: roundCoordinate(bbox.y),
    width: roundCoordinate(bbox.width),
    height: roundCoordinate(bbox.height),
  };
  if (normalized.width < 0 || normalized.height < 0) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  return normalized;
}

function normalizeIds(values, fieldName) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !SAFE_ID.test(value))) {
    throw new AiReviewError('ai_review.invalid_input', { message: `${fieldName} is invalid.` });
  }
  return [...new Set(values)].sort();
}

function normalizeRegions(values, page) {
  if (values === undefined) return undefined;
  if (!Array.isArray(values) || values.length > 500) throw new AiReviewError('ai_review.invalid_input');
  const spacingClasses = new Set(['normal', 'uniform-tracking', 'irregular', 'unknown']);
  return values.map(region => {
    if (!region || typeof region !== 'object' || Array.isArray(region)
      || typeof region.id !== 'string' || !SAFE_ID.test(region.id)
      || typeof region.text !== 'string' || region.text.length > 2_000) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    const confidence = Number(region.confidence);
    const dpi = Number(region.dpi);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1
      || !Number.isFinite(dpi) || dpi < 1 || dpi > 2_400) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    const bbox = normalizeBbox(region.bbox);
    if (!bbox || bbox.x < 0 || bbox.y < 0 || bbox.width < 0 || bbox.height < 0
      || bbox.x + bbox.width > 1.01 || bbox.y + bbox.height > 1.01) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    if (region.gapRatios !== undefined && !Array.isArray(region.gapRatios)) throw new AiReviewError('ai_review.invalid_input');
    const gapRatios = region.gapRatios === undefined ? undefined : region.gapRatios.map(value => roundCoordinate(value));
    if (gapRatios && (gapRatios.length > 500
      || gapRatios.some(value => value < 0 || value > 100))) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    if (region.tokenLengths !== undefined && !Array.isArray(region.tokenLengths)) throw new AiReviewError('ai_review.invalid_input');
    const tokenLengths = region.tokenLengths === undefined ? undefined : region.tokenLengths.map(Number);
    if (tokenLengths && (tokenLengths.length > 500
      || tokenLengths.some(value => !Number.isInteger(value) || value < 1 || value > 2_000))) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    const spacingClass = region.spacingClass === undefined ? undefined : String(region.spacingClass);
    if (spacingClass !== undefined && !spacingClasses.has(spacingClass)) throw new AiReviewError('ai_review.invalid_input');
    const source = region.source === undefined ? undefined : String(region.source);
    if (source !== undefined && !['native-text', 'ocr-text'].includes(source)) throw new AiReviewError('ai_review.invalid_input');
    return {
      id: region.id,
      page,
      text: region.text,
      normalizedText: normalizedText(region.normalizedText === undefined ? region.text : region.normalizedText),
      compactText: region.compactText === undefined ? undefined : String(region.compactText).normalize('NFKC').replace(/\s+/g, ''),
      spacingClass,
      gapRatios,
      tokenLengths,
      source,
      confidence,
      dpi,
      bbox,
    };
  });
}

function withStableIds(items, prefix, project = value => value) {
  if (!Array.isArray(items)) throw new AiReviewError('ai_review.invalid_input');
  const occurrences = new Map();
  return items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    const content = project(item);
    const canonicalContent = JSON.stringify(canonicalize(content));
    const occurrence = occurrences.get(canonicalContent) || 0;
    occurrences.set(canonicalContent, occurrence + 1);
    return { ...item, id: stableId(prefix, { content, occurrence }) };
  });
}

function normalizeEvidence(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  if (!EVIDENCE_KINDS.includes(input.kind)) throw new AiReviewError('ai_review.invalid_input');
  const page = Number(input.page);
  if (!Number.isInteger(page) || page < 1 || page > 100_000) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const confidence = input.confidence === undefined ? undefined : Number(input.confidence);
  if (confidence !== undefined && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const text = input.text === undefined ? undefined : String(input.text);
  const normalized = input.normalizedText === undefined
    ? (text === undefined ? undefined : normalizedText(text))
    : normalizedText(input.normalizedText);
  const sourceDiffIds = normalizeIds(input.sourceDiffIds, 'sourceDiffIds');
  const cropRef = input.cropRef === undefined ? undefined : String(input.cropRef);
  if (cropRef !== undefined && (!cropRef || cropRef.length > 512 || /^(?:data|file):/i.test(cropRef))) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const base = {
    kind: input.kind,
    page,
    bbox: normalizeBbox(input.bbox),
    text,
    normalizedText: normalized,
    confidence,
    sourceDiffIds,
    cropRef,
    regions: normalizeRegions(input.regions, page),
  };
  return { id: stableId('evidence', base), ...base };
}

function evidenceDeduplicationKey(evidence) {
  if (!['native-text', 'ocr-text'].includes(evidence.kind)) return evidence.id;
  return JSON.stringify(canonicalize({
    page: evidence.page,
    bbox: evidence.bbox,
    normalizedText: evidence.normalizedText,
  }));
}

function deduplicateEvidence(evidenceItems) {
  const byKey = new Map();
  for (const item of evidenceItems.map(normalizeEvidence)) {
    const key = evidenceDeduplicationKey(item);
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, item);
      continue;
    }
    const preferred = previous.kind === 'native-text' ? previous : item.kind === 'native-text' ? item : previous;
    const merged = normalizeEvidence({
      ...preferred,
      confidence: Math.max(previous.confidence ?? 0, item.confidence ?? 0),
      sourceDiffIds: [...previous.sourceDiffIds, ...item.sourceDiffIds],
      cropRef: preferred.cropRef || previous.cropRef || item.cropRef,
    });
    byKey.set(key, merged);
  }
  return [...byKey.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function collectStableReferenceIds(items, prefix) {
  return withStableIds(items || [], prefix, item => {
    const { id: _discarded, ...content } = item;
    return content;
  }).map(item => item.id).sort();
}

function createEvidenceBundle(input) {
  if (!input || !['comparison', 'preflight'].includes(input.reviewType)) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const references = {
    diffIds: collectStableReferenceIds(input.diffs, 'diff'),
    reviewItemIds: collectStableReferenceIds(input.reviewItems, 'review'),
    ruleIds: normalizeIds(input.ruleIds || [], 'ruleIds'),
  };
  const knownDiffIds = new Set(references.diffIds);
  const evidence = deduplicateEvidence(input.evidence || []);
  if (evidence.some(item => item.sourceDiffIds.some(id => !knownDiffIds.has(id)))) {
    throw new AiReviewError('ai_review.invalid_input', {
      message: 'Evidence references an unknown source diff.',
    });
  }
  const identity = { schemaVersion: 1, reviewType: input.reviewType, evidence, references };
  return Object.freeze({
    schemaVersion: 1,
    bundleId: stableId('bundle', identity),
    reviewType: input.reviewType,
    evidence: evidence.map(item => Object.freeze({ ...item })),
    references: Object.freeze(references),
  });
}

module.exports = {
  EVIDENCE_KINDS,
  SAFE_ID,
  canonicalize,
  createEvidenceBundle,
  deduplicateEvidence,
  normalizeBbox,
  normalizeEvidence,
  stableId,
  withStableIds,
};
