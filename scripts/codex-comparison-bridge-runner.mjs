#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { comparisonDocumentInstructions, comparisonDocumentPayload } = require('../lib/aiReview/comparisonDocumentPrompt.cjs');
const {
  comparisonDocumentReviewJsonSchema,
  normalizeComparisonDocumentReview,
  validateComparisonDocumentReview,
} = require('../lib/aiReview/comparisonDocumentContract.cjs');
const { bridgePaths, SAFE_JOB_ID } = require('../lib/aiReview/bridge/comparisonDocumentBridgeJobStore.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('../lib/aiReview/defaults.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT } = bridgePaths();
const mode = process.argv[2] || 'once';
const requestedJobId = process.argv[3] || '';
const codexCommand = process.env.CODEX_COMPARISON_CODEX_CMD || process.env.CODEX_BRIDGE_CODEX_CMD || 'codex';
const defaultCodexModel = process.env.CODEX_COMPARISON_MODEL || process.env.CODEX_BRIDGE_MODEL || DEFAULT_OPENAI_REVIEW_MODEL;
const defaultRequestedEffort = String(process.env.CODEX_COMPARISON_REASONING_EFFORT || DEFAULT_REVIEW_REASONING_EFFORT).trim().toLowerCase();
const defaultReasoningEffort = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']).has(defaultRequestedEffort)
  ? defaultRequestedEffort
  : DEFAULT_REVIEW_REASONING_EFFORT;
const allowedComparisonModels = new Set(['gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra']);
const allowedReasoningEfforts = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const timeoutMs = Math.max(60_000, Number(process.env.CODEX_COMPARISON_TIMEOUT_MS || 1_800_000));
const watchIntervalMs = Math.max(1_000, Number(process.env.CODEX_COMPARISON_WATCH_INTERVAL_MS || 5_000));

function quoteForCmd(value) {
  const text = String(value);
  return /[\s"&|<>^]/.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text;
}

async function readJson(filePath) {
  return JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, ''));
}

async function writeJson(filePath, value) {
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function exists(filePath) {
  try { await fs.access(filePath); return true; } catch { return false; }
}

async function pendingRequests() {
  const names = (await fs.readdir(REQUESTS_ROOT).catch(() => []))
    .filter(name => /^compare_[A-Za-z0-9_-]{16,72}\.json$/.test(name));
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

function codexPrompt(request, reviewRequest, manifest, evidenceText) {
  return [
    'You are running as the read-only GANI FLOW whole-document BEFORE/AFTER comparison bridge.',
    'Do not edit repository files, install software, browse the web, generate images, run shell commands, run Python, re-render PDFs, or invoke any external tool.',
    'Paired BEFORE and AFTER page JPEGs are attached directly to this request. Some AFTER images are already translation-aligned to BEFORE. High-resolution PRINT DETAIL crops may follow the whole-page pairs; use manifest.detailRegions to interpret them. Inspect all attached images directly.',
    'The complete UTF-8 evidence JSON is embedded below. Do not open or re-read files from disk; use only the attached images and this embedded evidence.',
    comparisonDocumentInstructions(),
    `Return a single JSON object matching result-schema.json. Job ID: ${request.jobId}.`,
    comparisonDocumentPayload(reviewRequest, manifest),
    'BEGIN_COMPARISON_EVIDENCE_JSON',
    evidenceText,
    'END_COMPARISON_EVIDENCE_JSON',
  ].join('\n\n');
}

function runCodex(jobDir, imagePaths, schemaPath, outputPath, logPath, prompt, model, reasoningEffort) {
  return new Promise(resolve => {
    const args = [
      'exec', '--cd', jobDir,
      '--sandbox', 'read-only',
      '--config', 'approval_policy=never',
      '--ephemeral', '--skip-git-repo-check',
      '--output-schema', schemaPath,
      '--output-last-message', outputPath,
      '--model', model,
      '--config', `model_reasoning_effort=${reasoningEffort}`,
    ];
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
    child.stdin.end(prompt);

    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      log.end(() => resolve(result));
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref?.();
      finish({ ok: false, error: `Codex comparison timed out after ${timeoutMs}ms.` });
    }, timeoutMs);
    timer.unref?.();
    child.on('error', error => finish({ ok: false, error: error.message }));
    child.on('close', code => finish({ ok: code === 0, error: code === 0 ? '' : `Codex exited with code ${code}.` }));
  });
}

async function usageFromLog(logPath) {
  try {
    const log = await fs.readFile(logPath, 'utf8');
    const matches = [...log.matchAll(/tokens used\s+([\d,]+)/gi)];
    if (!matches.length) return null;
    const totalTokens = Number(matches[matches.length - 1][1].replace(/,/g, ''));
    return Number.isFinite(totalTokens) ? { totalTokens, estimated: true } : null;
  } catch {
    return null;
  }
}

async function processRequest(request) {
  const jobDir = path.join(JOBS_ROOT, request.jobId);
  const statusPath = path.join(jobDir, 'status.json');
  const lockPath = path.join(jobDir, 'runner.lock');
  let lock;
  try { lock = await fs.open(lockPath, 'wx'); }
  catch (error) { if (error?.code === 'EEXIST') return false; throw error; }
  const responsePath = path.join(RESPONSES_ROOT, `${request.jobId}.json`);
  try {
    const codexModel = allowedComparisonModels.has(String(request.model || '').trim())
      ? String(request.model).trim()
      : defaultCodexModel;
    const requestedEffort = String(request.reasoningEffort || '').trim().toLowerCase();
    const reasoningEffort = allowedReasoningEfforts.has(requestedEffort) ? requestedEffort : defaultReasoningEffort;
    await writeJson(statusPath, { status: 'processing', jobId: request.jobId, updatedAt: new Date().toISOString() });
    const reviewRequest = await readJson(path.join(jobDir, 'review-request.json'));
    const manifest = await readJson(path.join(jobDir, 'manifest.json'));
    const evidenceText = await fs.readFile(path.join(jobDir, 'comparison-evidence.json'), 'utf8');
    const schemaPath = path.join(jobDir, 'result-schema.json');
    await writeJson(schemaPath, comparisonDocumentReviewJsonSchema);
    const outputPath = path.join(jobDir, 'model-output.json');
    const logPath = path.join(LOGS_ROOT, `${request.jobId}.log`);
    // runCodex already executes with cwd/--cd set to jobDir. Keeping image
    // arguments relative avoids Windows cmd.exe's ~8K command-line limit when
    // print comparison attaches many high-resolution detail crops.
    const beforePaths = request.beforePageImages || [];
    const afterPaths = request.afterPageImages || [];
    const detailPaths = request.detailImages || [];
    const imagePaths = [];
    const maxPages = Math.max(beforePaths.length, afterPaths.length);
    for (let index = 0; index < maxPages; index += 1) {
      if (beforePaths[index]) imagePaths.push(beforePaths[index]);
      if (afterPaths[index]) imagePaths.push(afterPaths[index]);
    }
    imagePaths.push(...detailPaths);
    const result = await runCodex(jobDir, imagePaths, schemaPath, outputPath, logPath, codexPrompt(request, reviewRequest, manifest, evidenceText), codexModel, reasoningEffort);
    if (!result.ok) throw new Error(result.error || 'Codex comparison failed.');
    const raw = await readJson(outputPath);
    const review = validateComparisonDocumentReview(normalizeComparisonDocumentReview(raw, reviewRequest), reviewRequest);
    const completedAt = new Date().toISOString();
    const response = {
      status: 'completed',
      jobId: request.jobId,
      provider: 'codex_bridge',
      model: codexModel,
      reasoningEffort,
      review,
      usage: await usageFromLog(logPath),
      completedAt,
    };
    await writeJson(responsePath, response);
    await writeJson(statusPath, { status: 'completed', jobId: request.jobId, updatedAt: completedAt });
    console.log(`[completed] ${request.jobId}`);
  } catch (error) {
    const completedAt = new Date().toISOString();
    const response = {
      status: 'failed',
      jobId: request.jobId,
      error: { code: 'ai_review.upstream_error', message: error instanceof Error ? error.message : 'Codex comparison failed.' },
      completedAt,
    };
    await writeJson(responsePath, response);
    await writeJson(statusPath, { status: 'failed', jobId: request.jobId, updatedAt: completedAt });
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
  if (requestedJobId && !SAFE_JOB_ID.test(requestedJobId)) throw new Error('Unsafe job ID.');
  if (mode === 'once') {
    const processed = await runOnce();
    if (!processed) console.log('No pending comparison bridge request.');
    return;
  }
  if (mode !== 'watch') throw new Error('Usage: node scripts/codex-comparison-bridge-runner.mjs <once|watch> [jobId]');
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
