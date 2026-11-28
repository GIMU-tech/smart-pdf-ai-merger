#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { referenceOrganizerInstructions, referenceOrganizerPayload } = require('../lib/aiReview/referenceOrganizerPrompt.cjs');
const {
  referenceOrganizerJsonSchema,
  validateReferenceOrganizerRequest,
  validateReferenceOrganizerResponse,
} = require('../lib/aiReview/referenceOrganizerContract.cjs');
const { bridgePaths, SAFE_JOB_ID } = require('../lib/aiReview/bridge/referenceOrganizerBridgeJobStore.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('../lib/aiReview/defaults.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT } = bridgePaths();
const mode = process.argv[2] || 'once';
const requestedJobId = process.argv[3] || '';
const codexCommand = process.env.CODEX_REFERENCE_ORGANIZER_CODEX_CMD || process.env.CODEX_BRIDGE_CODEX_CMD || 'codex';
const codexModel = process.env.CODEX_REFERENCE_ORGANIZER_MODEL || process.env.CODEX_BRIDGE_MODEL || DEFAULT_OPENAI_REVIEW_MODEL;
const effort = String(process.env.CODEX_REFERENCE_ORGANIZER_REASONING_EFFORT || DEFAULT_REVIEW_REASONING_EFFORT).trim().toLowerCase();
const reasoningEffort = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']).has(effort) ? effort : DEFAULT_REVIEW_REASONING_EFFORT;
const timeoutMs = Math.max(60_000, Number(process.env.CODEX_REFERENCE_ORGANIZER_TIMEOUT_MS || 600_000));

function quoteForCmd(value) {
  const text = String(value);
  return /[\s"&|<>^]/.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text;
}
async function readJson(filePath) { return JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')); }
async function writeJson(filePath, value) { await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); }
async function exists(filePath) { try { await fs.access(filePath); return true; } catch { return false; } }

async function pendingRequests() {
  const names = (await fs.readdir(REQUESTS_ROOT).catch(() => [])).filter(name => /^reference_[A-Za-z0-9_-]{16,72}\.json$/.test(name));
  const requests = [];
  for (const name of names) {
    const item = await readJson(path.join(REQUESTS_ROOT, name));
    if (!SAFE_JOB_ID.test(item?.jobId || '')) continue;
    if (requestedJobId && item.jobId !== requestedJobId) continue;
    if (await exists(path.join(RESPONSES_ROOT, `${item.jobId}.json`))) continue;
    requests.push(item);
  }
  return requests.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

function runCodex(jobDir, schemaPath, outputPath, logPath, prompt) {
  return new Promise(resolve => {
    const args = ['exec', '--cd', jobDir, '--sandbox', 'read-only', '--config', 'approval_policy=never', '--ephemeral', '--skip-git-repo-check', '--output-schema', schemaPath, '--output-last-message', outputPath, '--model', codexModel, '--config', `model_reasoning_effort=${reasoningEffort}`, '-'];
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
    const finish = value => { if (settled) return; settled = true; clearTimeout(timer); log.end(); resolve(value); };
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish({ ok: false, error: 'Codex reference organizer timed out.' }); }, timeoutMs);
    child.on('error', error => finish({ ok: false, error: error.message }));
    child.on('close', code => finish({ ok: code === 0, error: code === 0 ? '' : `Codex exited with code ${code}.` }));
  });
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
    await writeJson(statusPath, { status: 'processing', jobId: request.jobId, updatedAt: new Date().toISOString() });
    const organizerRequest = validateReferenceOrganizerRequest(await readJson(path.join(jobDir, 'organizer-request.json')));
    const schemaPath = path.join(jobDir, 'result-schema.json');
    await writeJson(schemaPath, referenceOrganizerJsonSchema);
    const outputPath = path.join(jobDir, 'model-output.json');
    const logPath = path.join(LOGS_ROOT, `${request.jobId}.log`);
    const prompt = [
      'You are running as the read-only GANI FLOW reference-organizer bridge.',
      'Do not edit files, install software, browse the web, or generate images.',
      referenceOrganizerInstructions(),
      `Return one JSON object matching result-schema.json. Job ID: ${request.jobId}.`,
      referenceOrganizerPayload(organizerRequest),
    ].join('\n\n');
    const result = await runCodex(jobDir, schemaPath, outputPath, logPath, prompt);
    if (!result.ok) throw new Error(result.error || 'Codex reference organization failed.');
    const organized = validateReferenceOrganizerResponse(await readJson(outputPath), organizerRequest);
    const response = { status: 'completed', jobId: request.jobId, provider: 'codex_bridge', model: codexModel, result: organized, completedAt: new Date().toISOString() };
    await writeJson(responsePath, response);
    await writeJson(statusPath, { status: 'completed', jobId: request.jobId, updatedAt: response.completedAt });
  } catch (error) {
    const response = { status: 'failed', jobId: request.jobId, error: { code: 'ai_review.upstream_error', message: error instanceof Error ? error.message : 'Codex reference organization failed.' }, completedAt: new Date().toISOString() };
    await writeJson(responsePath, response);
    await writeJson(statusPath, { status: 'failed', jobId: request.jobId, updatedAt: response.completedAt });
  } finally {
    await lock?.close();
    await fs.rm(lockPath, { force: true });
  }
  return true;
}

async function main() {
  await Promise.all([JOBS_ROOT, REQUESTS_ROOT, RESPONSES_ROOT, LOGS_ROOT].map(dir => fs.mkdir(dir, { recursive: true })));
  if (requestedJobId && !SAFE_JOB_ID.test(requestedJobId)) throw new Error('Unsafe job ID.');
  const requests = await pendingRequests();
  if (mode === 'once') {
    if (requests[0]) await processRequest(requests[0]);
    return;
  }
  if (mode !== 'watch') throw new Error('Usage: node scripts/codex-reference-organizer-runner.mjs <once|watch> [jobId]');
  while (true) {
    const pending = await pendingRequests();
    if (pending[0]) await processRequest(pending[0]);
    else await new Promise(resolve => setTimeout(resolve, 5000));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });