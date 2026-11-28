'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { AiReviewError } = require('../errors.cjs');
const { preflightAiReviewJsonSchema } = require('../responseValidation.cjs');

const SAFE_JOB_ID = /^review_[A-Za-z0-9_-]{16,72}$/;
const BRIDGE_ROOT = path.resolve(__dirname, '..', '..', '..', 'codex_bridge', 'preflight');
const JOBS_ROOT = path.join(BRIDGE_ROOT, 'jobs');
const REQUESTS_ROOT = path.join(BRIDGE_ROOT, 'requests');
const RESPONSES_ROOT = path.join(BRIDGE_ROOT, 'responses');
const LOGS_ROOT = path.join(BRIDGE_ROOT, 'logs');

function jobId() {
  return `review_${crypto.randomUUID().replace(/-/g, '')}`;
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

async function createPreflightBridgeJob(input) {
  await ensureRoots();
  const id = jobId();
  const jobDir = path.join(JOBS_ROOT, id);
  await fsp.mkdir(jobDir, { recursive: false });
  const pageImageNames = [];
  await Promise.all((input.pageImages || []).map(async (image, index) => {
    const name = `page-${String(index + 1).padStart(4, '0')}.jpg`;
    pageImageNames[index] = name;
    await fsp.writeFile(path.join(jobDir, name), image.buffer);
  }));
  await Promise.all([
    fsp.writeFile(path.join(jobDir, 'document-review.pdf'), input.reviewPdf),
    fsp.writeFile(path.join(jobDir, 'document-text.json'), input.textEvidence),
    writeJson(path.join(jobDir, 'manifest.json'), input.manifest),
    writeJson(path.join(jobDir, 'review-request.json'), input.request),
    writeJson(path.join(jobDir, 'result-schema.json'), preflightAiReviewJsonSchema),
  ]);
  const request = {
    schemaVersion: 1,
    jobId: id,
    jobDir: path.relative(BRIDGE_ROOT, jobDir).replace(/\\/g, '/'),
    pageImages: pageImageNames,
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

async function readPreflightBridgeJob(value) {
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
  createPreflightBridgeJob,
  readPreflightBridgeJob,
};
