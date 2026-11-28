'use strict';

const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { AiReviewError } = require('../errors.cjs');
const { comparisonDocumentReviewJsonSchema } = require('../comparisonDocumentContract.cjs');

const SAFE_JOB_ID = /^compare_[A-Za-z0-9_-]{16,72}$/;
const BRIDGE_ROOT = path.resolve(__dirname, '..', '..', '..', 'codex_bridge', 'comparison-document');
const JOBS_ROOT = path.join(BRIDGE_ROOT, 'jobs');
const REQUESTS_ROOT = path.join(BRIDGE_ROOT, 'requests');
const RESPONSES_ROOT = path.join(BRIDGE_ROOT, 'responses');
const LOGS_ROOT = path.join(BRIDGE_ROOT, 'logs');

function jobId() {
  return `compare_${crypto.randomUUID().replace(/-/g, '')}`;
}

function assertJobId(value) {
  if (typeof value !== 'string' || !SAFE_JOB_ID.test(value)) throw new AiReviewError('ai_review.invalid_input');
  return value;
}

async function ensureRoots() {
  await Promise.all([JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT].map(dir => fsp.mkdir(dir, { recursive: true })));
}

async function writeJson(filePath, value) {
  await fsp.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function createComparisonDocumentBridgeJob(input) {
  await ensureRoots();
  const id = jobId();
  const jobDir = path.join(JOBS_ROOT, id);
  await fsp.mkdir(jobDir, { recursive: false });
  const beforeNames = [];
  const afterNames = [];
  const detailNames = [];
  await Promise.all([
    ...(input.beforePageImages || []).map(async (image, index) => {
      const name = `before-page-${String(index + 1).padStart(4, '0')}.jpg`;
      beforeNames[index] = name;
      await fsp.writeFile(path.join(jobDir, name), image.buffer);
    }),
    ...(input.afterPageImages || []).map(async (image, index) => {
      const name = `after-page-${String(index + 1).padStart(4, '0')}.jpg`;
      afterNames[index] = name;
      await fsp.writeFile(path.join(jobDir, name), image.buffer);
    }),
    ...(input.detailImages || []).map(async (image, index) => {
      const extension = image.mimeType === 'image/png' ? 'png' : 'jpg';
      const name = `print-detail-${String(index + 1).padStart(4, '0')}.${extension}`;
      detailNames[index] = name;
      await fsp.writeFile(path.join(jobDir, name), image.buffer);
    }),
  ]);
  await Promise.all([
    fsp.writeFile(path.join(jobDir, 'comparison-evidence.json'), input.evidence),
    writeJson(path.join(jobDir, 'manifest.json'), input.manifest),
    writeJson(path.join(jobDir, 'review-request.json'), input.request),
    writeJson(path.join(jobDir, 'result-schema.json'), comparisonDocumentReviewJsonSchema),
  ]);
  const request = {
    schemaVersion: 1,
    jobId: id,
    jobDir: path.relative(BRIDGE_ROOT, jobDir).replace(/\\/g, '/'),
    model: input.model || '',
    reasoningEffort: input.reasoningEffort || '',
    beforePageImages: beforeNames,
    afterPageImages: afterNames,
    detailImages: detailNames,
    createdAt: new Date().toISOString(),
  };
  await writeJson(path.join(REQUESTS_ROOT, `${id}.json`), request);
  await writeJson(path.join(jobDir, 'status.json'), { status: 'queued', jobId: id, updatedAt: new Date().toISOString() });
  return { jobId: id, status: 'queued' };
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function readComparisonDocumentBridgeJob(value) {
  const id = assertJobId(value);
  await ensureRoots();
  const response = await readJsonIfExists(path.join(RESPONSES_ROOT, `${id}.json`));
  if (response) return response;
  const status = await readJsonIfExists(path.join(JOBS_ROOT, id, 'status.json'));
  if (!status) throw new AiReviewError('ai_review.invalid_input');
  return status;
}

function bridgePaths() {
  return { BRIDGE_ROOT, JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT };
}

module.exports = {
  SAFE_JOB_ID,
  assertJobId,
  bridgePaths,
  createComparisonDocumentBridgeJob,
  readComparisonDocumentBridgeJob,
};
