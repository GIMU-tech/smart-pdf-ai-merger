'use strict';

const { AiReviewError } = require('./errors.cjs');
const { SAFE_ID, stableId } = require('./evidencePayload.cjs');
const { isPlainObject, validateReviewRequest } = require('./providerTypes.cjs');

const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
const COMPARE_ACTIONS = Object.freeze(['keep', 'merge', 'suppress', 'escalate']);
const COMPARE_CATEGORIES = Object.freeze([
  'number', 'identifier', 'warning', 'copy', 'image', 'layout', 'ocr-noise',
]);
const PREFLIGHT_STATUSES = Object.freeze(['pass', 'fail', 'review']);

function boundedText(value, maximum = 2000) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maximum) : undefined;
}

function normalizePreflightAiReview(response, request) {
  if (!isPlainObject(response) || !Array.isArray(response.findings) || response.findings.length > 200) {
    throw new AiReviewError('ai_review.invalid_response');
  }
  const evidence = request?.bundle?.evidence ?? [];
  const evidenceIds = new Set(evidence.map(item => item.id));
  const ruleIds = new Set(request?.bundle?.references?.ruleIds ?? []);
  const evidenceByPage = new Map();
  for (const item of evidence) {
    if (!evidenceByPage.has(item.page)) evidenceByPage.set(item.page, []);
    evidenceByPage.get(item.page).push(item.id);
  }
  const onlyPage = evidenceByPage.size === 1 ? [...evidenceByPage.keys()][0] : undefined;
  const findings = [];
  for (const [index, raw] of response.findings.entries()) {
    if (!isPlainObject(raw)) continue;
    const requestedPage = Number(raw.page);
    const page = Number.isInteger(requestedPage) && evidenceByPage.has(requestedPage)
      ? requestedPage
      : onlyPage;
    if (!page) continue;
    const validEvidenceIds = Array.isArray(raw.evidenceIds)
      ? raw.evidenceIds.filter(id => evidenceIds.has(id) && evidenceByPage.get(page).includes(id))
      : [];
    const attachedEvidenceIds = [...new Set(validEvidenceIds.length ? validEvidenceIds : evidenceByPage.get(page).slice(0, 1))];
    if (!attachedEvidenceIds.length) continue;
    const foundText = boundedText(raw.foundText);
    const expectedText = boundedText(raw.expectedText);
    const suggestedFix = boundedText(raw.suggestedFix);
    const description = boundedText(raw.description)
      ?? (foundText && expectedText ? `'${foundText}' 표기를 '${expectedText}'로 확인할 필요가 있습니다.` : undefined);
    if (!description) continue;
    const ruleId = typeof raw.ruleId === 'string' && ruleIds.has(raw.ruleId) ? raw.ruleId : undefined;
    const requestedStatus = PREFLIGHT_STATUSES.includes(raw.status) ? raw.status : 'review';
    const status = requestedStatus === 'fail' && !ruleId ? 'review' : requestedStatus;
    const severity = SEVERITIES.includes(raw.severity) ? raw.severity : 'low';
    const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
      ? Math.max(0, Math.min(1, raw.confidence))
      : 0.7;
    const identity = {
      bundleId: request.bundle.bundleId,
      page,
      index,
      ruleId,
      foundText,
      expectedText,
      description,
    };
    findings.push({
      id: stableId('finding', identity),
      ...(ruleId ? { ruleId } : {}),
      source: 'ai',
      status,
      severity,
      page,
      evidenceIds: attachedEvidenceIds,
      ...(foundText ? { foundText } : {}),
      ...(expectedText ? { expectedText } : {}),
      description,
      ...(suggestedFix ? { suggestedFix } : {}),
      confidence,
    });
  }
  if (response.findings.length > 0 && findings.length === 0) {
    throw new AiReviewError('ai_review.invalid_response');
  }
  return { schemaVersion: 1, findings };
}

const compareAiReviewJsonSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'decisions'],
  properties: {
    schemaVersion: { type: 'integer', const: 1 },
    decisions: {
      type: 'array', maxItems: 200,
      items: {
        type: 'object', additionalProperties: false,
        required: [
          'id', 'action', 'relatedDiffIds', 'relatedReviewItemIds', 'evidenceIds',
          'severity', 'category', 'title', 'description', 'confidence', 'requiresHumanReview',
        ],
        properties: {
          id: { type: 'string', pattern: SAFE_ID.source },
          action: { type: 'string', enum: COMPARE_ACTIONS },
          relatedDiffIds: { type: 'array', items: { type: 'string', pattern: SAFE_ID.source }, uniqueItems: true },
          relatedReviewItemIds: { type: 'array', items: { type: 'string', pattern: SAFE_ID.source }, uniqueItems: true },
          evidenceIds: { type: 'array', minItems: 1, items: { type: 'string', pattern: SAFE_ID.source }, uniqueItems: true },
          severity: { type: 'string', enum: SEVERITIES },
          category: { type: 'string', enum: COMPARE_CATEGORIES },
          title: { type: 'string', minLength: 1, maxLength: 160 },
          description: { type: 'string', minLength: 1, maxLength: 2000 },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          requiresHumanReview: { type: 'boolean' },
        },
      },
    },
  },
});

const preflightAiReviewJsonSchema = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'findings'],
  properties: {
    schemaVersion: { type: 'integer', const: 1 },
    findings: {
      type: 'array', maxItems: 200,
      items: {
        type: 'object', additionalProperties: false,
        required: [
          'id', 'ruleId', 'source', 'status', 'severity', 'page', 'evidenceIds',
          'foundText', 'expectedText', 'description', 'suggestedFix', 'confidence',
        ],
        properties: {
          id: { type: 'string', pattern: SAFE_ID.source },
          ruleId: { anyOf: [{ type: 'string', pattern: SAFE_ID.source }, { type: 'null' }] },
          source: { type: 'string', const: 'ai' },
          status: { type: 'string', enum: PREFLIGHT_STATUSES },
          severity: { type: 'string', enum: SEVERITIES },
          page: { type: 'integer', minimum: 1 },
          evidenceIds: { type: 'array', minItems: 1, items: { type: 'string', pattern: SAFE_ID.source } },
          foundText: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] },
          expectedText: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] },
          description: { type: 'string', minLength: 1, maxLength: 2000 },
          suggestedFix: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
});

function invalidResponse() {
  throw new AiReviewError('ai_review.invalid_response');
}

function invalidReference() {
  throw new AiReviewError('ai_review.invalid_reference');
}

function assertExactKeys(value, required, optional = []) {
  if (!isPlainObject(value)) invalidResponse();
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  if (required.some(key => !Object.hasOwn(value, key)) || keys.some(key => !allowed.has(key))) invalidResponse();
}

function assertString(value, maximum = 2000) {
  if (typeof value !== 'string' || value.trim().length < 1 || value.length > maximum) invalidResponse();
}

function assertOptionalString(value, maximum = 2000) {
  if (value !== undefined && (typeof value !== 'string' || value.length > maximum)) invalidResponse();
}

function assertId(value) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) invalidResponse();
}

function assertEnum(value, allowed) {
  if (!allowed.includes(value)) invalidResponse();
}

function assertConfidence(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) invalidResponse();
}

function assertIdArray(value, { minimum = 0, references } = {}) {
  if (!Array.isArray(value) || value.length < minimum) invalidResponse();
  const ids = new Set();
  for (const id of value) {
    assertId(id);
    if (ids.has(id)) invalidResponse();
    if (references && !references.has(id)) invalidReference();
    ids.add(id);
  }
  return [...ids];
}

function validateCompareAiReview(response, request) {
  const { references } = validateReviewRequest('comparison', request);
  assertExactKeys(response, ['schemaVersion', 'decisions']);
  if (response.schemaVersion !== 1 || !Array.isArray(response.decisions) || response.decisions.length > 200) invalidResponse();
  const decisionIds = new Set();
  const decisions = response.decisions.map(decision => {
    assertExactKeys(decision, [
      'id', 'action', 'relatedDiffIds', 'relatedReviewItemIds', 'evidenceIds',
      'severity', 'category', 'title', 'description', 'confidence', 'requiresHumanReview',
    ]);
    assertId(decision.id);
    if (decisionIds.has(decision.id)) invalidResponse();
    decisionIds.add(decision.id);
    assertEnum(decision.action, COMPARE_ACTIONS);
    const relatedDiffIds = assertIdArray(decision.relatedDiffIds, { references: references.diffIds });
    const relatedReviewItemIds = assertIdArray(decision.relatedReviewItemIds, { references: references.reviewItemIds });
    const evidenceIds = assertIdArray(decision.evidenceIds, { minimum: 1, references: references.evidenceIds });
    if (relatedDiffIds.length + relatedReviewItemIds.length === 0) invalidResponse();
    if (decision.action === 'merge' && relatedDiffIds.length + relatedReviewItemIds.length < 2) invalidResponse();
    assertEnum(decision.severity, SEVERITIES);
    assertEnum(decision.category, COMPARE_CATEGORIES);
    assertString(decision.title, 160);
    assertString(decision.description);
    assertConfidence(decision.confidence);
    if (typeof decision.requiresHumanReview !== 'boolean') invalidResponse();
    return {
      ...decision,
      relatedDiffIds,
      relatedReviewItemIds,
      evidenceIds,
    };
  });
  return { schemaVersion: 1, decisions };
}

function validatePreflightAiReview(response, request) {
  const { references } = validateReviewRequest('preflight', request);
  assertExactKeys(response, ['schemaVersion', 'findings']);
  if (response.schemaVersion !== 1 || !Array.isArray(response.findings) || response.findings.length > 200) invalidResponse();
  const findingIds = new Set();
  const findings = response.findings.map(finding => {
    assertExactKeys(
      finding,
      ['id', 'source', 'status', 'severity', 'page', 'evidenceIds', 'description', 'confidence'],
      ['ruleId', 'foundText', 'expectedText', 'suggestedFix'],
    );
    assertId(finding.id);
    if (findingIds.has(finding.id)) invalidResponse();
    findingIds.add(finding.id);
    if (finding.source !== 'ai') invalidResponse();
    assertEnum(finding.status, PREFLIGHT_STATUSES);
    assertEnum(finding.severity, SEVERITIES);
    if (!Number.isInteger(finding.page) || finding.page < 1) invalidResponse();
    const evidenceIds = assertIdArray(finding.evidenceIds, { minimum: 1, references: references.evidenceIds });
    if (!evidenceIds.some(id => references.evidencePages.get(id) === finding.page)) invalidReference();
    if (finding.ruleId !== undefined) {
      assertId(finding.ruleId);
      if (!references.ruleIds.has(finding.ruleId)) invalidReference();
    }
    if (finding.status === 'fail' && finding.ruleId === undefined) invalidReference();
    assertString(finding.description);
    assertOptionalString(finding.foundText);
    assertOptionalString(finding.expectedText);
    assertOptionalString(finding.suggestedFix);
    assertConfidence(finding.confidence);
    return { ...finding, evidenceIds };
  });
  return { schemaVersion: 1, findings };
}

module.exports = {
  COMPARE_ACTIONS,
  COMPARE_CATEGORIES,
  PREFLIGHT_STATUSES,
  SEVERITIES,
  compareAiReviewJsonSchema,
  preflightAiReviewJsonSchema,
  normalizePreflightAiReview,
  validateCompareAiReview,
  validatePreflightAiReview,
};
