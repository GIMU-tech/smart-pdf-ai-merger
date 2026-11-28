'use strict';

const assert = require('node:assert/strict');
const {
  validateReferenceOrganizerRequest,
  validateReferenceOrganizerResponse,
} = require('./referenceOrganizerContract.cjs');
const { runReferenceOrganizer } = require('./referenceOrganizerService.cjs');

const request = validateReferenceOrganizerRequest({
  schemaVersion: 1,
  candidates: [
    { id: 'candidate_model_001', label: '모델명', expected: 'PD-138KR', sourceName: 'guide.pptx', sourceLocation: '1슬라이드', sourceText: '모델명 PD-138KR' },
    { id: 'candidate_sales_002', label: 'PPS 지원', expected: '갤럭시 초고속 충전 2.0 대응 가능', sourceName: 'guide.pptx', sourceLocation: '2슬라이드', sourceText: 'PPS 지원 → 갤럭시 초고속 충전 2.0 대응 가능' },
  ],
});

const normalized = validateReferenceOrganizerResponse({
  schemaVersion: 1,
  items: [
    { id: 'candidate_model_001', category: 'required', label: '모델명', expected: 'PD-138KR', ruleType: 'exactValue', severity: 'critical', confidence: 0.99 },
    { id: 'candidate_sales_002', category: 'reference', label: 'PPS 지원', expected: '갤럭시 초고속 충전 2.0 대응 가능', ruleType: 'exactValue', severity: 'medium', confidence: 0.9 },
  ],
}, request);
assert.equal(normalized.items[0].category, 'required');
assert.equal(normalized.items[1].category, 'reference');

(async () => {
  const queued = await runReferenceOrganizer({ ...request, provider: 'codex_bridge' }, {
    env: {},
    createBridgeJob: async () => ({ status: 'queued', jobId: 'reference_test_1234567890' }),
  });
  assert.equal(queued.status, 'queued');

  let openAiConfig;
  const completed = await runReferenceOrganizer({ ...request, provider: 'openai' }, {
    env: { OPENAI_API_KEY: 'test-key', AI_REFERENCE_ORGANIZER_MODEL: 'future-model' },
    providerFactory: config => {
      openAiConfig = config;
      return {
        id: 'openai', model: config.model,
        organize: async () => ({ schemaVersion: 1, items: normalized.items }),
      };
    },
  });
  assert.equal(openAiConfig.model, 'future-model');
  assert.equal(completed.status, 'completed');
  assert.equal(completed.provider, 'openai');

  let defaultConfig;
  await runReferenceOrganizer({ ...request, provider: 'openai' }, {
    env: { OPENAI_API_KEY: 'test-key' },
    providerFactory: config => {
      defaultConfig = config;
      return {
        id: 'openai', model: config.model,
        organize: async () => ({ schemaVersion: 1, items: normalized.items }),
      };
    },
  });
  assert.equal(defaultConfig.model, 'gpt-5.6-sol');
  assert.equal(defaultConfig.reasoningEffort, 'medium');

  console.log('referenceOrganizer backend verification passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});