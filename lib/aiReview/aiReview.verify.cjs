'use strict';

const assert = require('node:assert/strict');
const { createEvidenceBundle, stableId, withStableIds } = require('./evidencePayload.cjs');
const { createAiReviewProvider } = require('./providerFactory.cjs');
const { validateCompareAiReview, validatePreflightAiReview } = require('./responseValidation.cjs');
const { reviewWithFallback, runAiReview } = require('./reviewService.cjs');
const { AiReviewError } = require('./errors.cjs');

function makeComparisonRequest() {
  const diffs = [{ page: 1, type: 'text', before: '19,000', after: '19,500' }];
  const reviewItems = [{ page: 1, category: 'number', severity: 'critical' }];
  const stableDiff = withStableIds(diffs, 'diff', item => item)[0];
  const bundle = createEvidenceBundle({
    reviewType: 'comparison',
    diffs,
    reviewItems,
    evidence: [
      { kind: 'ocr-text', page: 1, text: '19,500', confidence: 0.8, sourceDiffIds: [stableDiff.id] },
      { kind: 'native-text', page: 1, text: '19,500', confidence: 1, sourceDiffIds: [stableDiff.id] },
    ],
  });
  return { schemaVersion: 1, promptVersion: 1, policy: 'balanced', bundle };
}

function makePreflightRequest() {
  const ruleId = stableId('rule', { expected: 'LE-0210500' });
  const bundle = createEvidenceBundle({
    reviewType: 'preflight',
    ruleIds: [ruleId],
    evidence: [{
      kind: 'native-text', page: 2, text: 'LE-0210500\n제품문 의', sourceDiffIds: [],
      regions: [{
        id: 'region_spacing_001', text: '제품문 의', compactText: '제품문의', spacingClass: 'irregular',
        gapRatios: [1.5], tokenLengths: [3, 1], source: 'native-text', confidence: 1, dpi: 72,
        bbox: { x: 0.1, y: 0.2, width: 0.2, height: 0.05 },
      }],
    }],
  });
  return { schemaVersion: 1, promptVersion: 2, profileId: 'profile_test', bundle };
}

async function main() {
  const comparisonRequest = makeComparisonRequest();
  const sameComparisonRequest = makeComparisonRequest();
  assert.equal(comparisonRequest.bundle.bundleId, sameComparisonRequest.bundle.bundleId);
  assert.deepEqual(comparisonRequest, sameComparisonRequest);
  assert.equal(comparisonRequest.bundle.evidence.length, 1);
  assert.equal(comparisonRequest.bundle.evidence[0].kind, 'native-text');

  const duplicateBundle = createEvidenceBundle({
    reviewType: 'comparison',
    diffs: [{ page: 1, type: 'pixel' }, { page: 1, type: 'pixel' }],
    evidence: [],
  });
  assert.equal(duplicateBundle.references.diffIds.length, 2);
  assert.notEqual(duplicateBundle.references.diffIds[0], duplicateBundle.references.diffIds[1]);

  assert.throws(
    () => createEvidenceBundle({
      reviewType: 'comparison',
      diffs: [],
      evidence: [{ kind: 'native-text', page: 1, text: 'unknown', sourceDiffIds: ['diff_unknown'] }],
    }),
    error => error instanceof AiReviewError && error.code === 'ai_review.invalid_input',
  );

  const mockProvider = createAiReviewProvider({
    env: { AI_REVIEW_PROVIDER: 'mock' },
    allowMock: true,
  });
  const comparison = await runAiReview('comparison', comparisonRequest, {
    env: { AI_REVIEW_MAX_RETRIES: '0' },
    provider: mockProvider,
  });
  assert.equal(comparison.status, 'completed');
  assert.equal(comparison.provider, 'mock');
  assert.equal(comparison.review.decisions[0].evidenceIds[0], comparisonRequest.bundle.evidence[0].id);

  const preflightRequest = makePreflightRequest();
  assert.equal(preflightRequest.bundle.evidence[0].regions[0].spacingClass, 'irregular');
  assert.equal(preflightRequest.bundle.evidence[0].regions[0].compactText, '제품문의');
  const preflight = await runAiReview('preflight', preflightRequest, {
    env: { AI_REVIEW_MAX_RETRIES: '0' },
    provider: mockProvider,
  });
  assert.equal(preflight.review.findings[0].status, 'review');

  const unstableProvider = {
    id: 'unstable-mock',
    modelFor: () => 'unstable-v1',
    reviewComparison: async () => ({ schemaVersion: 1, decisions: [] }),
    reviewPreflight: async () => ({
      findings: [{
        id: '잘못된 ID', source: 'assistant', status: 'fail', severity: 'unknown', page: '2',
        evidenceIds: ['unknown_evidence'], foundText: '제품 무의', expectedText: '제품 문의',
        description: '제품 문의 문구에 오타가 있습니다.', confidence: 2,
      }],
    }),
  };
  const normalizedPreflight = await runAiReview('preflight', preflightRequest, {
    env: { AI_REVIEW_MAX_RETRIES: '0' },
    provider: unstableProvider,
  });
  assert.match(normalizedPreflight.review.findings[0].id, /^finding_/);
  assert.equal(normalizedPreflight.review.findings[0].source, 'ai');
  assert.equal(normalizedPreflight.review.findings[0].status, 'review');
  assert.equal(normalizedPreflight.review.findings[0].severity, 'low');
  assert.equal(normalizedPreflight.review.findings[0].page, 2);
  assert.equal(normalizedPreflight.review.findings[0].evidenceIds[0], preflightRequest.bundle.evidence[0].id);
  assert.equal(normalizedPreflight.review.findings[0].confidence, 1);

  const invalidCompare = {
    ...comparison.review,
    decisions: [{ ...comparison.review.decisions[0], relatedDiffIds: ['diff_unknown'] }],
  };
  assert.throws(
    () => validateCompareAiReview(invalidCompare, comparisonRequest),
    error => error instanceof AiReviewError && error.code === 'ai_review.invalid_reference',
  );

  const invalidPreflight = {
    schemaVersion: 1,
    findings: [{
      id: 'finding_unknown', source: 'ai', status: 'fail', severity: 'high', page: 2,
      evidenceIds: [preflightRequest.bundle.evidence[0].id], description: 'Invented required rule.', confidence: 1,
    }],
  };
  assert.throws(
    () => validatePreflightAiReview(invalidPreflight, preflightRequest),
    error => error instanceof AiReviewError && error.code === 'ai_review.invalid_reference',
  );

  let externalFetchCalled = false;
  assert.throws(
    () => createAiReviewProvider({ env: {}, fetchImpl: async () => { externalFetchCalled = true; } }),
    error => error instanceof AiReviewError && error.code === 'ai_review.not_configured',
  );
  assert.equal(externalFetchCalled, false);

  const deterministicResult = Object.freeze({ diffs: Object.freeze([{ id: 'existing-diff' }]) });
  const fallback = await reviewWithFallback('comparison', comparisonRequest, deterministicResult, {
    env: {}, fetchImpl: async () => { externalFetchCalled = true; },
  });
  assert.equal(fallback.status, 'failed');
  assert.equal(fallback.warning.code, 'ai_review.not_configured');
  assert.equal(fallback.deterministicResult, deterministicResult);
  assert.equal(externalFetchCalled, false);

  console.log('aiReview verification passed');
}

main().catch(error => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  process.exitCode = 1;
});
