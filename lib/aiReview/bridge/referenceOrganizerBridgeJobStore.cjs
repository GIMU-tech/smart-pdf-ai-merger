'use strict';

const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { AiReviewError } = require('../errors.cjs');
const { referenceOrganizerJsonSchema } = require('../referenceOrganizerContract.cjs');

const SAFE_JOB_ID = /^reference_[A-Za-z0-9_-]{16,72}$/;
const BRIDGE_ROOT = path.resolve(__dirname, '..', '..', '..', 'codex_bridge', 'reference-organizer');
const JOBS_ROOT = path.join(BRIDGE_ROOT, 'jobs');
const REQUESTS_ROOT = path.join(BRIDGE_ROOT, 'requests');
const RESPONSES_ROOT = path.join(BRIDGE_ROOT, 'responses');
const LOGS_ROOT = path.join(BRIDGE_ROOT, 'logs');

async function ensureRoots() {
  await Promise.all([JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT].map(dir => fsp.mkdir(dir, { recursive: true })));
}

async function writeJson(filePath, value) {
  await fsp.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function assertJobId(value) {
  if (typeof value !== 'string' || !SAFE_JOB_ID.test(value)) throw new AiReviewError('ai_review.invalid_input');
  return value;
}

async function createReferenceOrganizerBridgeJob(request) {
  await ensureRoots();
  const jobId = `reference_${crypto.randomUUID().replace(/-/g, '')}`;
  const jobDir = path.join(JOBS_ROOT, jobId);
  await fsp.mkdir(jobDir, { recursive: false });
  await Promise.all([
    writeJson(path.join(jobDir, 'organizer-request.json'), request),
    writeJson(path.join(jobDir, 'result-schema.json'), referenceOrganizerJsonSchema),
    writeJson(path.join(jobDir, 'status.json'), { status: 'queued', jobId, updatedAt: new Date().toISOString() }),
  ]);
  await writeJson(path.join(REQUESTS_ROOT, `${jobId}.json`), {
    schemaVersion: 1,
    jobId,
    jobDir: path.relative(BRIDGE_ROOT, jobDir).replace(/\\/g, '/'),
    createdAt: new Date().toISOString(),
  });
  return { status: 'queued', jobId };
}

async function readJsonIfExists(filePath) {
  try { return JSON.parse(await fsp.readFile(filePath, 'utf8')); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function readReferenceOrganizerBridgeJob(value) {
  const jobId = assertJobId(value);
  await ensureRoots();
  const response = await readJsonIfExists(path.join(RESPONSES_ROOT, `${jobId}.json`));
  if (response) return response;
  const status = await readJsonIfExists(path.join(JOBS_ROOT, jobId, 'status.json'));
  if (!status) throw new AiReviewError('ai_review.invalid_input');
  return status;
}

function bridgePaths() {
  return { BRIDGE_ROOT, JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT };
}

module.exports = {
  SAFE_JOB_ID,
  bridgePaths,
  createReferenceOrganizerBridgeJob,
  readReferenceOrganizerBridgeJob,
};