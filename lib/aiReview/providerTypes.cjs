'use strict';

const { AiReviewError } = require('./errors.cjs');
const { SAFE_ID } = require('./evidencePayload.cjs');

const REVIEW_PROVIDER_IDS = Object.freeze(['openai', 'anthropic', 'gemini', 'nvidia', 'codex_bridge', 'mock']);
const REVIEW_KINDS = Object.freeze(['comparison', 'preflight']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function invalidInput(field) {
  throw new AiReviewError('ai_review.invalid_input', { message: `Invalid AI review field: ${field}` });
}

function validateEvidenceBundle(bundle, expectedKind) {
  if (!isPlainObject(bundle)
    || bundle.schemaVersion !== 1
    || bundle.reviewType !== expectedKind
    || typeof bundle.bundleId !== 'string'
    || !SAFE_ID.test(bundle.bundleId)
    || !Array.isArray(bundle.evidence)
    || !isPlainObject(bundle.references)) {
    invalidInput('bundle');
  }
  const evidenceIds = new Set();
  const evidencePages = new Map();
  for (const evidence of bundle.evidence) {
    if (!isPlainObject(evidence)
      || typeof evidence.id !== 'string'
      || !SAFE_ID.test(evidence.id)
      || !Number.isInteger(evidence.page)
      || evidence.page < 1
      || evidenceIds.has(evidence.id)) {
      invalidInput(`bundle.evidence[${evidenceIds.size}]`);
    }
    evidenceIds.add(evidence.id);
    evidencePages.set(evidence.id, evidence.page);
  }
  const referenceSets = {};
  for (const name of ['diffIds', 'reviewItemIds', 'ruleIds']) {
    const values = bundle.references[name];
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !SAFE_ID.test(value))) {
      invalidInput(`bundle.references.${name}`);
    }
    referenceSets[name] = new Set(values);
    if (referenceSets[name].size !== values.length) invalidInput(`bundle.references.${name}.duplicates`);
  }
  return { evidenceIds, evidencePages, ...referenceSets };
}

function validateReviewRequest(kind, input) {
  if (!REVIEW_KINDS.includes(kind) || !isPlainObject(input)) {
    invalidInput('request');
  }
  if (input.schemaVersion !== 1 || ![1, 2, 3].includes(input.promptVersion)) {
    invalidInput('promptVersion');
  }
  const references = validateEvidenceBundle(input.bundle, kind);
  const pageImages = input.pageImages === undefined ? [] : input.pageImages;
  if (!Array.isArray(pageImages) || pageImages.length > 6) {
    invalidInput('pageImages');
  }
  const evidencePages = new Set(input.bundle.evidence.map(evidence => evidence.page));
  const imagePages = new Set();
  for (const image of pageImages) {
    if (!isPlainObject(image)
      || !Number.isInteger(image.page) || image.page < 1 || !evidencePages.has(image.page) || imagePages.has(image.page)
      || image.mimeType !== 'image/jpeg'
      || typeof image.dataUrl !== 'string'
      || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image.dataUrl)
      || image.dataUrl.length > 1_500_000
      || !Number.isInteger(image.width) || image.width < 1 || image.width > 4_000
      || !Number.isInteger(image.height) || image.height < 1 || image.height > 8_000) {
      invalidInput(`pageImages[${imagePages.size}]`);
    }
    imagePages.add(image.page);
  }
  if (kind === 'preflight') {
    if (typeof input.profileId !== 'string' || !SAFE_ID.test(input.profileId)) {
      invalidInput('profileId');
    }
  }
  return { input, references, pageImages };
}

function assertReviewProvider(provider) {
  if (!provider
    || typeof provider.id !== 'string'
    || typeof provider.reviewComparison !== 'function'
    || typeof provider.reviewPreflight !== 'function') {
    throw new AiReviewError('ai_review.not_configured');
  }
  return provider;
}

module.exports = {
  REVIEW_KINDS,
  REVIEW_PROVIDER_IDS,
  assertReviewProvider,
  isPlainObject,
  validateEvidenceBundle,
  validateReviewRequest,
};
