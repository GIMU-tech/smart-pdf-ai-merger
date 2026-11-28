'use strict';

const { spawn } = require('child_process');
const path = require('path');
const { AiReviewError, toAiReviewError } = require('./errors.cjs');
const {
  validateReferenceOrganizerRequest,
  validateReferenceOrganizerResponse,
} = require('./referenceOrganizerContract.cjs');
const { createOpenAiReferenceOrganizerProvider } = require('./adapters/openaiReferenceOrganizerProvider.cjs');
const { createReferenceOrganizerBridgeJob } = require('./bridge/referenceOrganizerBridgeJobStore.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('./defaults.cjs');

function clean(value) { return typeof value === 'string' ? value.trim() : ''; }

async function runReferenceOrganizer(input, options = {}) {
  const request = validateReferenceOrganizerRequest(input);
  const env = options.env || process.env;
  const requestedProvider = clean(options.providerId || input.provider);
  const providerId = requestedProvider === 'configured' || !requestedProvider
    ? clean(env.AI_REFERENCE_ORGANIZER_PROVIDER || env.AI_PREFLIGHT_DOCUMENT_PROVIDER || env.AI_REVIEW_PROVIDER)
    : requestedProvider;

  if (providerId === 'codex_bridge') {
    const createBridgeJob = options.createBridgeJob || createReferenceOrganizerBridgeJob;
    const job = await createBridgeJob(request);
    if (/^(1|true|yes)$/i.test(clean(env.CODEX_REFERENCE_ORGANIZER_AUTO_RUN || env.CODEX_PREFLIGHT_AUTO_RUN))) {
      const runner = path.resolve(__dirname, '..', '..', 'scripts', 'codex-reference-organizer-runner.mjs');
      const child = spawn(process.execPath, [runner, 'once', job.jobId], {
        cwd: path.resolve(__dirname, '..', '..'),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env },
      });
      child.unref();
    }
    return job;
  }
  if (providerId !== 'openai') throw new AiReviewError('ai_review.not_configured');

  const providerFactory = options.providerFactory || createOpenAiReferenceOrganizerProvider;
  const provider = providerFactory({
    apiKey: clean(env.OPENAI_API_KEY),
    model: clean(env.AI_REFERENCE_ORGANIZER_MODEL || env.AI_PREFLIGHT_MODEL) || DEFAULT_OPENAI_REVIEW_MODEL,
    baseUrl: clean(env.OPENAI_AI_REVIEW_BASE_URL),
    fetchImpl: options.fetchImpl || globalThis.fetch,
    reasoningEffort: clean(env.AI_REFERENCE_ORGANIZER_REASONING_EFFORT) || DEFAULT_REVIEW_REASONING_EFFORT,
  });
  try {
    const raw = await provider.organize(request, { signal: options.signal });
    const result = validateReferenceOrganizerResponse(raw, request);
    return { status: 'completed', provider: provider.id, model: provider.model, result };
  } catch (error) {
    throw toAiReviewError(error);
  }
}

module.exports = { runReferenceOrganizer };