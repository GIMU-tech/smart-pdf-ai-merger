'use strict';

const assert = require('node:assert/strict');
const {
  comparisonDocumentReviewJsonSchema,
  validateComparisonDocumentReview,
} = require('./comparisonDocumentContract.cjs');
const { comparisonDocumentInstructions } = require('./comparisonDocumentPrompt.cjs');
const { runComparisonDocumentReview, validatePackage } = require('./comparisonDocumentReviewService.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('./defaults.cjs');

function request() {
  return {
    schemaVersion: 1,
    promptVersion: 2,
    policy: 'recall-first',
    pageCountBefore: 1,
    pageCountAfter: 1,
    evidenceIds: ['pair_page_001', 'hint_001'],
  };
}

function packageInput(provider = 'openai') {
  return {
    provider,
    request: request(),
    manifest: {
      schemaVersion: 1,
      packageId: 'comparison_package_001',
      pageCountBefore: 1,
      pageCountAfter: 1,
      pageAlignments: [{ page: 1, applied: false, offsetX: 0, offsetY: 0 }],
    },
    evidence: Buffer.from(JSON.stringify({
      schemaVersion: 1,
      pages: [{
        evidenceId: 'pair_page_001',
        pageBefore: 1,
        pageAfter: 1,
        before: { text: '70W', blocks: [] },
        after: { text: '65W', blocks: [] },
        localHints: [{ evidenceId: 'hint_001', type: 'number_changed' }],
      }],
    })),
    beforePageImages: [{ name: 'before-page-0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('jpeg-before') }],
    afterPageImages: [{ name: 'after-page-0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('jpeg-after') }],
  };
}

const sampleReview = {
  schemaVersion: 1,
  findings: [{
    id: 'finding_001',
    category: 'number',
    severity: 'critical',
    pageBefore: 1,
    pageAfter: 1,
    beforeText: '70W',
    afterText: '65W',
    bboxBefore: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
    bboxAfter: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
    description: '정격 출력 표기가 변경되었습니다.',
    suggestedDisposition: 'fix_required',
    confidence: 0.99,
    evidenceIds: ['pair_page_001', 'hint_001'],
  }],
};

(async () => {
  assert.equal(comparisonDocumentReviewJsonSchema.properties.findings.maxItems, 400);
  const validated = validatePackage(packageInput());
  assert.equal(validated.request.policy, 'recall-first');
  assert.equal(validateComparisonDocumentReview(sampleReview, request()).findings[0].category, 'number');
  assert.match(comparisonDocumentInstructions(), /IMPORTANT OUTPUT LANGUAGE/);
  assert.match(comparisonDocumentInstructions(), /translation-aligned/);
  assert.match(comparisonDocumentInstructions(), /Do not use shell commands/);

  let config;
  const completed = await runComparisonDocumentReview(packageInput('openai'), {
    env: { OPENAI_API_KEY: 'test-key' },
    providerFactory: value => {
      config = value;
      return {
        id: 'openai',
        model: value.model,
        reasoningEffort: value.reasoningEffort,
        reviewPackage: async () => ({
          review: sampleReview,
          usage: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 30, reasoningTokens: 10, totalTokens: 130, estimated: false },
        }),
      };
    },
  });
  assert.equal(config.model, DEFAULT_OPENAI_REVIEW_MODEL);
  assert.equal(config.reasoningEffort, DEFAULT_REVIEW_REASONING_EFFORT);
  assert.equal(completed.model, 'gpt-5.6-sol');
  assert.equal(completed.reasoningEffort, 'medium');
  assert.equal(completed.usage.totalTokens, 130);

  let bridgeInput;
  const routedBridgePackage = {
    ...packageInput('codex_bridge'),
    model: 'gpt-5.6-luna',
    reasoningEffort: 'high',
  };
  const queued = await runComparisonDocumentReview(routedBridgePackage, {
    env: { CODEX_COMPARISON_AUTO_RUN: 'false' },
    createBridgeJob: async input => {
      bridgeInput = input;
      return { status: 'queued', jobId: 'compare_test_1234567890' };
    },
  });
  assert.equal(queued.status, 'queued');
  assert.equal(bridgeInput.model, 'gpt-5.6-luna');
  assert.equal(bridgeInput.reasoningEffort, 'high');
  assert.throws(
    () => validatePackage({ ...packageInput('codex_bridge'), model: 'not-a-real-model' }),
    error => error?.code === 'ai_review.invalid_input',
  );

  console.log('comparisonDocumentReview.verify: whole-document contract, per-job Codex model routing, defaults, usage and providers ok');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
