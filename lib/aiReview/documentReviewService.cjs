'use strict';

const { AiReviewError, toAiReviewError } = require('./errors.cjs');
const { spawn } = require('child_process');
const path = require('path');
const { validateReviewRequest } = require('./providerTypes.cjs');
const { normalizePreflightAiReview, validatePreflightAiReview } = require('./responseValidation.cjs');
const { createOpenAiDocumentReviewProvider } = require('./adapters/openaiDocumentReviewProvider.cjs');
const { createPreflightBridgeJob } = require('./bridge/preflightBridgeJobStore.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('./defaults.cjs');

const DOCUMENT_REVIEW_MAX_COMBINED_BYTES = 42 * 1024 * 1024;

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function validatePackage(input) {
  validateReviewRequest('preflight', input.request);
  if (!input.manifest || input.manifest.schemaVersion !== 1
    || !Number.isInteger(input.manifest.pageCount) || input.manifest.pageCount < 1
    || typeof input.manifest.packageSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(input.manifest.packageSha256)
    || !Buffer.isBuffer(input.reviewPdf) || input.reviewPdf.length < 5
    || input.reviewPdf.subarray(0, 5).toString('ascii') !== '%PDF-'
    || !Buffer.isBuffer(input.textEvidence) || input.textEvidence.length < 2) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  if (input.reviewPdf.length + input.textEvidence.length > DOCUMENT_REVIEW_MAX_COMBINED_BYTES) {
    throw new AiReviewError('ai_review.payload_too_large');
  }
  const pageImages = Array.isArray(input.pageImages) ? input.pageImages : [];
  const pageImageBytes = pageImages.reduce((total, image) => total + (Buffer.isBuffer(image?.buffer) ? image.buffer.length : 0), 0);
  if (pageImages.length > 32
    || pageImageBytes > DOCUMENT_REVIEW_MAX_COMBINED_BYTES
    || pageImages.some(image => image?.mimeType !== 'image/jpeg' || !Buffer.isBuffer(image.buffer))) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  if (input.manifest.pageCount !== input.request.bundle.evidence.length) {
    throw new AiReviewError('ai_review.invalid_input', { message: 'Manifest and evidence page counts differ.' });
  }
  return input;
}

async function runDocumentReview(input, options = {}) {
  const validated = validatePackage(input);
  const env = options.env || process.env;
  const requestedProvider = clean(options.providerId || input.provider);
  const providerId = requestedProvider === 'configured' || !requestedProvider
    ? clean(env.AI_PREFLIGHT_DOCUMENT_PROVIDER || env.AI_REVIEW_PROVIDER)
    : requestedProvider;
  if (providerId === 'codex_bridge') {
    const job = await createPreflightBridgeJob(validated);
    if (/^(1|true|yes)$/i.test(clean(env.CODEX_PREFLIGHT_AUTO_RUN))) {
      const runner = path.resolve(__dirname, '..', '..', 'scripts', 'codex-preflight-bridge-runner.mjs');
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

  const provider = createOpenAiDocumentReviewProvider({
    apiKey: clean(env.OPENAI_API_KEY),
    model: clean(env.AI_PREFLIGHT_MODEL) || DEFAULT_OPENAI_REVIEW_MODEL,
    baseUrl: clean(env.OPENAI_AI_REVIEW_BASE_URL),
    fetchImpl: options.fetchImpl || globalThis.fetch,
    reasoningEffort: clean(env.AI_PREFLIGHT_REASONING_EFFORT) || DEFAULT_REVIEW_REASONING_EFFORT,
  });
  try {
    const raw = await provider.reviewPackage(validated, { signal: options.signal });
    const review = validatePreflightAiReview(normalizePreflightAiReview(raw, validated.request), validated.request);
    return { status: 'completed', provider: provider.id, model: provider.model, review };
  } catch (error) {
    throw toAiReviewError(error);
  }
}

module.exports = { DOCUMENT_REVIEW_MAX_COMBINED_BYTES, runDocumentReview, validatePackage };
