'use strict';

const { AiReviewError } = require('./errors.cjs');

const CATEGORIES = ['identifier', 'number', 'copy', 'warning', 'barcode', 'image', 'dieline', 'geometry', 'layout', 'other'];
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const SUGGESTED_DISPOSITIONS = ['fix_required', 'review', 'likely_nuisance'];
const SAFE_ID = /^[A-Za-z][A-Za-z0-9._:-]{2,127}$/;

const normalizedBboxJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y', 'width', 'height'],
  properties: {
    x: { type: 'number', minimum: 0, maximum: 1 },
    y: { type: 'number', minimum: 0, maximum: 1 },
    width: { type: 'number', minimum: 0, maximum: 1 },
    height: { type: 'number', minimum: 0, maximum: 1 },
  },
};

const comparisonDocumentReviewJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'findings'],
  properties: {
    schemaVersion: { type: 'integer', const: 1 },
    findings: {
      type: 'array',
      maxItems: 400,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id', 'category', 'severity', 'pageBefore', 'pageAfter', 'beforeText', 'afterText',
          'bboxBefore', 'bboxAfter', 'description', 'suggestedDisposition', 'confidence', 'evidenceIds',
        ],
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9._:-]{2,127}$' },
          category: { type: 'string', enum: CATEGORIES },
          severity: { type: 'string', enum: SEVERITIES },
          pageBefore: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
          pageAfter: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
          beforeText: { type: 'string', maxLength: 4000 },
          afterText: { type: 'string', maxLength: 4000 },
          bboxBefore: { anyOf: [normalizedBboxJsonSchema, { type: 'null' }] },
          bboxAfter: { anyOf: [normalizedBboxJsonSchema, { type: 'null' }] },
          description: { type: 'string', minLength: 1, maxLength: 4000 },
          suggestedDisposition: { type: 'string', enum: SUGGESTED_DISPOSITIONS },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          evidenceIds: {
            type: 'array',
            maxItems: 32,
            items: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9._:-]{2,127}$' },
          },
        },
      },
    },
  },
};

function clean(value, maxLength = 4000) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().slice(0, maxLength) : '';
}

function integerOrNull(value, max) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : null;
}

function bboxOrNull(value) {
  if (!value || typeof value !== 'object') return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const width = Number(value.width);
  const height = Number(value.height);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const clamp = number => Math.min(1, Math.max(0, number));
  const result = { x: clamp(x), y: clamp(y), width: clamp(width), height: clamp(height) };
  if (result.width <= 0 || result.height <= 0) return null;
  return result;
}

function validateComparisonDocumentRequest(input) {
  if (!input || input.schemaVersion !== 1 || input.promptVersion !== 2 || input.policy !== 'recall-first') {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const pageCountBefore = Number(input.pageCountBefore);
  const pageCountAfter = Number(input.pageCountAfter);
  if (!Number.isInteger(pageCountBefore) || pageCountBefore < 1 || pageCountBefore > 200
    || !Number.isInteger(pageCountAfter) || pageCountAfter < 1 || pageCountAfter > 200
    || !Array.isArray(input.evidenceIds) || input.evidenceIds.length < 1 || input.evidenceIds.length > 2000) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const evidenceIds = [];
  const seen = new Set();
  for (const rawId of input.evidenceIds) {
    const id = clean(rawId, 128);
    if (!SAFE_ID.test(id) || seen.has(id)) throw new AiReviewError('ai_review.invalid_input');
    seen.add(id);
    evidenceIds.push(id);
  }
  return {
    schemaVersion: 1,
    promptVersion: 2,
    policy: 'recall-first',
    pageCountBefore,
    pageCountAfter,
    evidenceIds,
  };
}

function normalizeComparisonDocumentReview(value, request) {
  const validatedRequest = validateComparisonDocumentRequest(request);
  const allowedEvidenceIds = new Set(validatedRequest.evidenceIds);
  const findings = [];
  const seen = new Set();
  for (const raw of Array.isArray(value?.findings) ? value.findings.slice(0, 400) : []) {
    const id = clean(raw?.id, 128);
    if (!SAFE_ID.test(id) || seen.has(id)) continue;
    const description = clean(raw?.description, 4000);
    if (!description) continue;
    seen.add(id);
    const category = CATEGORIES.includes(raw?.category) ? raw.category : 'other';
    const severity = SEVERITIES.includes(raw?.severity) ? raw.severity : 'medium';
    const suggestedDisposition = SUGGESTED_DISPOSITIONS.includes(raw?.suggestedDisposition)
      ? raw.suggestedDisposition
      : 'review';
    const confidenceValue = Number(raw?.confidence);
    const evidenceIds = [...new Set((Array.isArray(raw?.evidenceIds) ? raw.evidenceIds : [])
      .map(item => clean(item, 128))
      .filter(item => allowedEvidenceIds.has(item)))].slice(0, 32);
    findings.push({
      id,
      category,
      severity,
      pageBefore: integerOrNull(raw?.pageBefore, validatedRequest.pageCountBefore),
      pageAfter: integerOrNull(raw?.pageAfter, validatedRequest.pageCountAfter),
      beforeText: clean(raw?.beforeText, 4000),
      afterText: clean(raw?.afterText, 4000),
      bboxBefore: bboxOrNull(raw?.bboxBefore),
      bboxAfter: bboxOrNull(raw?.bboxAfter),
      description,
      suggestedDisposition,
      confidence: Number.isFinite(confidenceValue) ? Math.min(1, Math.max(0, confidenceValue)) : 0.5,
      evidenceIds,
    });
  }
  return { schemaVersion: 1, findings };
}

function validateComparisonDocumentReview(value, request) {
  const normalized = normalizeComparisonDocumentReview(value, request);
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.findings)) {
    throw new AiReviewError('ai_review.invalid_response');
  }
  return normalized;
}

module.exports = {
  CATEGORIES,
  SEVERITIES,
  SUGGESTED_DISPOSITIONS,
  comparisonDocumentReviewJsonSchema,
  validateComparisonDocumentRequest,
  normalizeComparisonDocumentReview,
  validateComparisonDocumentReview,
};
