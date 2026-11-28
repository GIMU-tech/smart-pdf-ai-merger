#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { fullDocumentReviewInstructions, fullDocumentReviewPayload } = require('../lib/aiReview/documentReviewPrompt.cjs');
const {
  normalizePreflightAiReview,
  preflightAiReviewJsonSchema,
  validatePreflightAiReview,
} = require('../lib/aiReview/responseValidation.cjs');
const { bridgePaths, SAFE_JOB_ID } = require('../lib/aiReview/bridge/preflightBridgeJobStore.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('../lib/aiReview/defaults.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const { BRIDGE_ROOT, JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT } = bridgePaths();
const mode = process.argv[2] || 'once';
const requestedJobId = process.argv[3] || '';
const codexCommand = process.env.CODEX_PREFLIGHT_CODEX_CMD || process.env.CODEX_BRIDGE_CODEX_CMD || 'codex';
const codexModel = process.env.CODEX_PREFLIGHT_MODEL || process.env.CODEX_BRIDGE_MODEL || DEFAULT_OPENAI_REVIEW_MODEL;
const requestedReasoningEffort = String(process.env.CODEX_PREFLIGHT_REASONING_EFFORT || DEFAULT_REVIEW_REASONING_EFFORT).trim().toLowerCase();
const codexReasoningEffort = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']).has(requestedReasoningEffort)
  ? requestedReasoningEffort
  : DEFAULT_REVIEW_REASONING_EFFORT;
const timeoutMs = Math.max(60_000, Number(process.env.CODEX_PREFLIGHT_TIMEOUT_MS || 1_800_000));
const watchIntervalMs = Math.max(1_000, Number(process.env.CODEX_PREFLIGHT_WATCH_INTERVAL_MS || 5_000));

function quoteForCmd(value) {
  const text = String(value);
  if (!/[\s"&|<>^]/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}

async function ensureRoots() {
  await Promise.all([BRIDGE_ROOT, JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT].map(dir => fs.mkdir(dir, { recursive: true })));
}

async function readJson(filePath) {
  return JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, ''));
}

async function writeJson(filePath, value) {
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function pendingRequests() {
  await ensureRoots();
  const names = (await fs.readdir(REQUESTS_ROOT)).filter(name => /^review_[A-Za-z0-9_-]{16,72}\.json$/.test(name));
  const requests = [];
  for (const name of names) {
    const item = await readJson(path.join(REQUESTS_ROOT, name));
    if (!SAFE_JOB_ID.test(item?.jobId || '')) continue;
    if (requestedJobId && item.jobId !== requestedJobId) continue;
    if (await exists(path.join(RESPONSES_ROOT, `${item.jobId}.json`))) continue;
    requests.push(item);
  }
  return requests.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)));
}

function codexPrompt(request, reviewRequest, manifest) {
  return [
    'You are running as the read-only GANI FLOW document-review bridge.',
    'Do not edit repository files, install software, browse the web, or generate images.',
    'Inspect the attached rendered page images and the files document-review.pdf and document-text.json in the current directory.',
    'The PDF and images represent the complete document in page order. The JSON contains extracted text and stable evidence IDs.',
    fullDocumentReviewInstructions(),
    `Return a single JSON object matching result-schema.json. Job ID: ${request.jobId}.`,
    fullDocumentReviewPayload(reviewRequest, manifest),
  ].join('\n\n');
}

function runCodex(jobDir, imagePaths, schemaPath, outputPath, logPath, prompt) {
  return new Promise(resolve => {
    const args = [
      'exec',
      '--cd', jobDir,
      '--sandbox', 'read-only',
      '--config', 'approval_policy=never',
      '--ephemeral',
      '--skip-git-repo-check',
      '--output-schema', schemaPath,
      '--output-last-message', outputPath,
    ];
    args.push('--model', codexModel);
    args.push('--config', `model_reasoning_effort=${codexReasoningEffort}`);
    if (imagePaths.length) args.push('--image', ...imagePaths);
    args.push('-');

    const log = createWriteStream(logPath, { flags: 'a' });
    log.write(`[${new Date().toISOString()}] ${codexCommand} ${args.join(' ')}\n`);
    const spawnOptions = { cwd: jobDir, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } };
    const child = process.platform === 'win32'
      ? spawn([codexCommand, ...args].map(quoteForCmd).join(' '), [], { ...spawnOptions, shell: true })
      : spawn(codexCommand, args, spawnOptions);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.stdin.write(prompt);
    child.stdin.end();

    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      log.end();
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref?.();
      finish({ ok: false, error: `Codex review timed out after ${timeoutMs}ms.` });
    }, timeoutMs);
    timer.unref?.();
    child.on('error', error => finish({ ok: false, error: error.message }));
    child.on('close', code => finish({ ok: code === 0, error: code === 0 ? '' : `Codex exited with code ${code}.` }));
  });
}

async function processRequest(request) {
  const jobDir = path.join(JOBS_ROOT, request.jobId);
  const statusPath = path.join(jobDir, 'status.json');
  const lockPath = path.join(jobDir, 'runner.lock');
  let lock;
  try {
    lock = await fs.open(lockPath, 'wx');
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  const responsePath = path.join(RESPONSES_ROOT, `${request.jobId}.json`);
  try {
    await writeJson(statusPath, { status: 'processing', jobId: request.jobId, updatedAt: new Date().toISOString() });
    const reviewRequest = await readJson(path.join(jobDir, 'review-request.json'));
    const manifest = await readJson(path.join(jobDir, 'manifest.json'));
    const schemaPath = path.join(jobDir, 'result-schema.json');
    await writeJson(schemaPath, preflightAiReviewJsonSchema);
    const outputPath = path.join(jobDir, 'model-output.json');
    const logPath = path.join(LOGS_ROOT, `${request.jobId}.log`);
    const imagePaths = (request.pageImages || []).slice(0, 24).map(name => path.join(jobDir, name));
    const result = await runCodex(
      jobDir,
      imagePaths,
      schemaPath,
      outputPath,
      logPath,
      codexPrompt(request, reviewRequest, manifest),
    );
    if (!result.ok) throw new Error(result.error || 'Codex review failed.');
    const raw = await readJson(outputPath);
    const review = validatePreflightAiReview(normalizePreflightAiReview(raw, reviewRequest), reviewRequest);
    const response = {
      status: 'completed',
      jobId: request.jobId,
      provider: 'codex_bridge',
      model: codexModel || 'codex-default',
      review,
      completedAt: new Date().toISOString(),
    };
    await writeJson(responsePath, response);
    await writeJson(statusPath, { status: 'completed', jobId: request.jobId, updatedAt: response.completedAt });
    console.log(`[completed] ${request.jobId}`);
  } catch (error) {
    const response = {
      status: 'failed',
      jobId: request.jobId,
      error: { code: 'ai_review.upstream_error', message: error instanceof Error ? error.message : 'Codex review failed.' },
      completedAt: new Date().toISOString(),
    };
    await writeJson(responsePath, response);
    await writeJson(statusPath, { status: 'failed', jobId: request.jobId, updatedAt: response.completedAt });
    console.error(`[failed] ${request.jobId}: ${response.error.message}`);
  } finally {
    await lock?.close();
    await fs.rm(lockPath, { force: true });
  }
  return true;
}

async function runOnce() {
  const requests = await pendingRequests();
  if (!requests.length) return false;
  return processRequest(requests[0]);
}

async function main() {
  await ensureRoots();
  if (requestedJobId && !SAFE_JOB_ID.test(requestedJobId)) throw new Error('Unsafe job ID.');
  if (mode === 'once') {
    const processed = await runOnce();
    if (!processed) console.log('No pending preflight bridge request.');
    return;
  }
  if (mode !== 'watch') throw new Error('Usage: node scripts/codex-preflight-bridge-runner.mjs <once|watch> [jobId]');
  console.log(`Watching ${REQUESTS_ROOT} every ${watchIntervalMs}ms`);
  while (true) {
    while (await runOnce()) { /* drain queued jobs serially */ }
    await new Promise(resolve => setTimeout(resolve, watchIntervalMs));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
