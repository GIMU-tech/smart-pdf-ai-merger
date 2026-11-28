'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { runDocumentReview, validatePackage } = require('./documentReviewService.cjs');
const { bridgePaths } = require('./bridge/preflightBridgeJobStore.cjs');

function request() {
  return {
    schemaVersion: 1,
    promptVersion: 3,
    profileId: 'profile_basic_review',
    profile: { schemaVersion: 1, id: 'profile_basic_review', name: '기본 검수', rules: [] },
    policy: { mode: 'gpt-primary-whole-document-review' },
    bundle: {
      schemaVersion: 1,
      reviewType: 'preflight',
      bundleId: 'bundle_document_review_001',
      evidence: [{ id: 'evidence_page_001', page: 1, kind: 'native-text', text: '제품문의' }],
      references: { diffIds: [], reviewItemIds: [], ruleIds: [] },
    },
    pageImages: [],
  };
}

function packageInput(provider = 'openai') {
  return {
    provider,
    request: request(),
    manifest: {
      schemaVersion: 1,
      pageCount: 1,
      packageSha256: 'a'.repeat(64),
    },
    reviewPdf: Buffer.from('%PDF-1.7\nreview'),
    textEvidence: Buffer.from('{"schemaVersion":1}'),
    pageImages: [],
  };
}

async function main() {
  assert.equal(validatePackage(packageInput()).manifest.pageCount, 1);

  let receivedBody;
  const completed = await runDocumentReview(packageInput('openai'), {
    env: {
      OPENAI_API_KEY: 'test-key',
      AI_PREFLIGHT_MODEL: 'gpt-test',
      AI_PREFLIGHT_REASONING_EFFORT: 'high',
    },
    fetchImpl: async (_url, options) => {
      receivedBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: JSON.stringify({ schemaVersion: 1, findings: [] }) }),
      };
    },
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.provider, 'openai');
  assert.equal(receivedBody.input[0].content[0].type, 'input_file');
  assert.equal(receivedBody.input[0].content[0].detail, 'high');
  assert.equal(receivedBody.text.format.type, 'json_schema');

  let defaultBody;
  const defaultCompleted = await runDocumentReview(packageInput('openai'), {
    env: { OPENAI_API_KEY: 'test-key' },
    fetchImpl: async (_url, options) => {
      defaultBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ output_text: JSON.stringify({ schemaVersion: 1, findings: [] }) }),
      };
    },
  });
  assert.equal(defaultCompleted.model, 'gpt-5.6-sol');
  assert.equal(defaultBody.model, 'gpt-5.6-sol');
  assert.equal(defaultBody.reasoning.effort, 'medium');

  const queued = await runDocumentReview(packageInput('codex_bridge'), {
    env: { CODEX_PREFLIGHT_AUTO_RUN: 'false' },
  });
  assert.equal(queued.status, 'queued');
  const roots = bridgePaths();
  await Promise.all([
    fs.rm(path.join(roots.JOBS_ROOT, queued.jobId), { recursive: true, force: true }),
    fs.rm(path.join(roots.REQUESTS_ROOT, `${queued.jobId}.json`), { force: true }),
    fs.rm(path.join(roots.RESPONSES_ROOT, `${queued.jobId}.json`), { force: true }),
  ]);
  console.log('documentReview.verify: ok');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
