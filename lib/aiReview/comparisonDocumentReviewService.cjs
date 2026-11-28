'use strict';

const { spawn } = require('child_process');
const path = require('path');
const { AiReviewError, toAiReviewError } = require('./errors.cjs');
const {
  validateComparisonDocumentRequest,
  validateComparisonDocumentReview,
} = require('./comparisonDocumentContract.cjs');
const { createOpenAiComparisonDocumentProvider } = require('./adapters/openaiComparisonDocumentProvider.cjs');
const {
  createComparisonDocumentBridgeJob,
} = require('./bridge/comparisonDocumentBridgeJobStore.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('./defaults.cjs');

const COMPARISON_DOCUMENT_MAX_COMBINED_BYTES = 42 * 1024 * 1024;
const COMPARISON_DOCUMENT_MAX_PAGE_IMAGES = 128;
const COMPARISON_DOCUMENT_MAX_DETAIL_IMAGES = 48;
const COMPARISON_DOCUMENT_ALLOWED_MODELS = new Set(['gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra']);
const COMPARISON_DOCUMENT_ALLOWED_REASONING_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function requestedModel(value) {
  const model = clean(value);
  if (!model) return '';
  if (!COMPARISON_DOCUMENT_ALLOWED_MODELS.has(model)) throw new AiReviewError('ai_review.invalid_input');
  return model;
}

function requestedReasoningEffort(value) {
  const effort = clean(value).toLowerCase();
  if (!effort) return '';
  if (!COMPARISON_DOCUMENT_ALLOWED_REASONING_EFFORTS.has(effort)) throw new AiReviewError('ai_review.invalid_input');
  return effort;
}

function jsonBuffer(value) {
  try {
    return JSON.parse(Buffer.from(value).toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new AiReviewError('ai_review.invalid_input', { cause: error });
  }
}

function validatePackage(input) {
  const request = validateComparisonDocumentRequest(input?.request);
  const manifest = input?.manifest;
  if (!manifest || manifest.schemaVersion !== 1
    || !Number.isInteger(manifest.pageCountBefore) || manifest.pageCountBefore !== request.pageCountBefore
    || !Number.isInteger(manifest.pageCountAfter) || manifest.pageCountAfter !== request.pageCountAfter
    || typeof manifest.packageId !== 'string' || !manifest.packageId.trim()
    || !Buffer.isBuffer(input.evidence) || input.evidence.length < 2) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const evidenceObject = jsonBuffer(input.evidence);
  if (evidenceObject?.schemaVersion !== 1 || !Array.isArray(evidenceObject.pages)) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  const evidenceIds = new Set();
  for (const page of evidenceObject.pages) {
    if (typeof page?.evidenceId === 'string') evidenceIds.add(page.evidenceId);
    for (const hint of Array.isArray(page?.localHints) ? page.localHints : []) {
      if (typeof hint?.evidenceId === 'string') evidenceIds.add(hint.evidenceId);
    }
    for (const block of Array.isArray(page?.before?.blocks) ? page.before.blocks : []) {
      if (typeof block?.evidenceId === 'string') evidenceIds.add(block.evidenceId);
    }
    for (const block of Array.isArray(page?.after?.blocks) ? page.after.blocks : []) {
      if (typeof block?.evidenceId === 'string') evidenceIds.add(block.evidenceId);
    }
  }
  if (request.evidenceIds.some(id => !evidenceIds.has(id))) throw new AiReviewError('ai_review.invalid_input');

  const beforePageImages = Array.isArray(input.beforePageImages) ? input.beforePageImages : [];
  const afterPageImages = Array.isArray(input.afterPageImages) ? input.afterPageImages : [];
  const detailImages = Array.isArray(input.detailImages) ? input.detailImages : [];
  const pageImages = [...beforePageImages, ...afterPageImages];
  const imageBytes = [...pageImages, ...detailImages].reduce((total, image) => total + (Buffer.isBuffer(image?.buffer) ? image.buffer.length : 0), 0);
  const combinedBytes = imageBytes + input.evidence.length;
  if (beforePageImages.length !== request.pageCountBefore
    || afterPageImages.length !== request.pageCountAfter
    || pageImages.length > COMPARISON_DOCUMENT_MAX_PAGE_IMAGES
    || detailImages.length > COMPARISON_DOCUMENT_MAX_DETAIL_IMAGES
    || combinedBytes > COMPARISON_DOCUMENT_MAX_COMBINED_BYTES
    || pageImages.some(image => image?.mimeType !== 'image/jpeg' || !Buffer.isBuffer(image.buffer))
    || detailImages.some(image => !['image/png', 'image/jpeg'].includes(image?.mimeType) || !Buffer.isBuffer(image.buffer))) {
    throw new AiReviewError('ai_review.invalid_input');
  }
  return {
    ...input,
    model: requestedModel(input.model),
    reasoningEffort: requestedReasoningEffort(input.reasoningEffort),
    request,
    manifest,
    beforePageImages,
    afterPageImages,
    detailImages,
  };
}

async function runComparisonDocumentReview(input, options = {}) {
  const validated = validatePackage(input);
  const env = options.env || process.env;
  const requestedProvider = clean(options.providerId || input.provider);
  const providerId = requestedProvider === 'configured' || !requestedProvider
    ? clean(env.AI_COMPARISON_DOCUMENT_PROVIDER || env.AI_COMPARE_DOCUMENT_PROVIDER || env.AI_REVIEW_PROVIDER)
    : requestedProvider;

  if (providerId === 'codex_bridge') {
    const createBridgeJob = options.createBridgeJob || createComparisonDocumentBridgeJob;
    const job = await createBridgeJob(validated);
    if (/^(1|true|yes)$/i.test(clean(env.CODEX_COMPARISON_AUTO_RUN || env.CODEX_PREFLIGHT_AUTO_RUN))) {
      const runner = path.resolve(__dirname, '..', '..', 'scripts', 'codex-comparison-bridge-runner.mjs');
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

  const model = clean(env.AI_COMPARISON_DOCUMENT_MODEL || env.AI_COMPARE_MODEL) || DEFAULT_OPENAI_REVIEW_MODEL;
  const reasoningEffort = clean(env.AI_COMPARISON_DOCUMENT_REASONING_EFFORT || env.AI_COMPARE_REASONING_EFFORT)
    || DEFAULT_REVIEW_REASONING_EFFORT;
  const providerFactory = options.providerFactory || createOpenAiComparisonDocumentProvider;
  const provider = providerFactory({
    apiKey: clean(env.OPENAI_API_KEY),
    model,
    baseUrl: clean(env.OPENAI_AI_REVIEW_BASE_URL),
    fetchImpl: options.fetchImpl || globalThis.fetch,
    reasoningEffort,
  });
  try {
    const raw = await provider.reviewPackage(validated, { signal: options.signal });
    const review = validateComparisonDocumentReview(raw.review, validated.request);
    return {
      status: 'completed',
      provider: provider.id,
      model: provider.model,
      reasoningEffort: provider.reasoningEffort || reasoningEffort,
      review,
      usage: raw.usage || null,
    };
  } catch (error) {
    throw toAiReviewError(error);
  }
}

module.exports = {
  COMPARISON_DOCUMENT_MAX_COMBINED_BYTES,
  COMPARISON_DOCUMENT_MAX_PAGE_IMAGES,
  COMPARISON_DOCUMENT_MAX_DETAIL_IMAGES,
  COMPARISON_DOCUMENT_ALLOWED_MODELS,
  validatePackage,
  runComparisonDocumentReview,
};
