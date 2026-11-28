'use strict';

const { AiReviewError } = require('./errors.cjs');

const CATEGORIES = ['required', 'reference', 'forbidden', 'ignore'];
const RULE_TYPES = ['requiredText', 'exactValue', 'number', 'forbiddenText', 'consistency', 'spellingSpacing', 'semantic'];
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const SAFE_ID = /^[A-Za-z][A-Za-z0-9._:-]{2,127}$/;

const referenceOrganizerJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'items'],
  properties: {
    schemaVersion: { type: 'integer', const: 1 },
    items: {
      type: 'array',
      maxItems: 400,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'category', 'label', 'expected', 'ruleType', 'severity', 'confidence'],
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9._:-]{2,127}$' },
          category: { type: 'string', enum: CATEGORIES },
          label: { type: 'string', minLength: 1, maxLength: 200 },
          expected: { type: 'string', maxLength: 2000 },
          ruleType: { type: 'string', enum: RULE_TYPES },
          severity: { type: 'string', enum: SEVERITIES },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
};

function text(value, max) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().slice(0, max) : '';
}

function validateReferenceOrganizerRequest(input) {
  if (!input || input.schemaVersion !== 1 || !Array.isArray(input.candidates)
    || input.candidates.length < 1 || input.candidates.length > 400) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const ids = new Set();
  const candidates = input.candidates.map(candidate => {
    const id = text(candidate?.id, 128);
    const label = text(candidate?.label, 200);
    const expected = text(candidate?.expected, 2000);
    const sourceName = text(candidate?.sourceName, 300);
    const sourceLocation = text(candidate?.sourceLocation, 200);
    const sourceText = text(candidate?.sourceText, 4000);
    if (!SAFE_ID.test(id) || ids.has(id) || !label || !sourceName || !sourceLocation || !sourceText) {
      throw new AiReviewError('ai_review.invalid_input');
    }
    ids.add(id);
    return { id, label, expected, sourceName, sourceLocation, sourceText };
  });
  return { schemaVersion: 1, candidates };
}

function normalizeReferenceOrganizerResponse(value, request) {
  const items = Array.isArray(value?.items) ? value.items : [];
  const allowedIds = new Set(request.candidates.map(candidate => candidate.id));
  const seen = new Set();
  const normalized = [];
  for (const item of items) {
    const id = text(item?.id, 128);
    if (!allowedIds.has(id) || seen.has(id)) continue;
    const category = CATEGORIES.includes(item?.category) ? item.category : 'reference';
    const label = text(item?.label, 200);
    const expected = text(item?.expected, 2000);
    const ruleType = RULE_TYPES.includes(item?.ruleType)
      ? item.ruleType
      : category === 'forbidden' ? 'forbiddenText' : 'exactValue';
    const severity = SEVERITIES.includes(item?.severity) ? item.severity : 'high';
    const confidence = Number(item?.confidence);
    if (!label) continue;
    seen.add(id);
    normalized.push({
      id,
      category,
      label,
      expected,
      ruleType: category === 'forbidden' ? 'forbiddenText' : ruleType,
      severity,
      confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.5,
    });
  }
  return { schemaVersion: 1, items: normalized };
}

function validateReferenceOrganizerResponse(value, request) {
  const normalized = normalizeReferenceOrganizerResponse(value, request);
  if (!normalized.items.length) throw new AiReviewError('ai_review.invalid_response');
  return normalized;
}

module.exports = {
  CATEGORIES,
  RULE_TYPES,
  SEVERITIES,
  referenceOrganizerJsonSchema,
  validateReferenceOrganizerRequest,
  normalizeReferenceOrganizerResponse,
  validateReferenceOrganizerResponse,
};