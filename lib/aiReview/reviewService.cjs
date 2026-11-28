'use strict';

const { AiReviewError, publicAiReviewError, toAiReviewError } = require('./errors.cjs');
const { createAiReviewProvider } = require('./providerFactory.cjs');
const { validateReviewRequest } = require('./providerTypes.cjs');
const {
  normalizePreflightAiReview,
  validateCompareAiReview,
  validatePreflightAiReview,
} = require('./responseValidation.cjs');

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024;
const HARD_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function payloadByteLength(input) {
  try {
    return Buffer.byteLength(JSON.stringify(input), 'utf8');
  } catch (error) {
    throw new AiReviewError('ai_review.invalid_input', { cause: error });
  }
}

async function callWithTimeout(callback, timeoutMs, parentSignal) {
  if (parentSignal?.aborted) throw new AiReviewError('ai_review.cancelled');
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parentSignal.reason);
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('AI review timeout'));
  }, timeoutMs);
  timer.unref?.();
  try {
    return await callback(controller.signal);
  } catch (error) {
    if (timedOut) throw new AiReviewError('ai_review.timeout', { cause: error });
    if (parentSignal?.aborted || controller.signal.aborted) {
      throw new AiReviewError('ai_review.cancelled', { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

async function runAiReview(kind, request, options = {}) {
  const env = options.env || process.env;
  validateReviewRequest(kind, request);
  const maximumBytes = boundedInteger(
    env.AI_REVIEW_MAX_PAYLOAD_BYTES,
    DEFAULT_MAX_PAYLOAD_BYTES,
    32 * 1024,
    HARD_MAX_PAYLOAD_BYTES,
  );
  if (payloadByteLength(request) > maximumBytes) {
    throw new AiReviewError('ai_review.payload_too_large');
  }
  const timeoutMs = boundedInteger(env.AI_REVIEW_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 1_000, 120_000);
  const maxRetries = boundedInteger(env.AI_REVIEW_MAX_RETRIES, 1, 0, 1);
  const provider = options.provider || createAiReviewProvider({
    env,
    fetchImpl: options.fetchImpl,
    allowMock: Boolean(options.allowMock),
    mockResponses: options.mockResponses,
  });
  const invoke = kind === 'comparison'
    ? provider.reviewComparison.bind(provider)
    : provider.reviewPreflight.bind(provider);
  const validate = kind === 'comparison' ? validateCompareAiReview : validatePreflightAiReview;

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const rawResponse = await callWithTimeout(
        signal => invoke(request, { signal }),
        timeoutMs,
        options.signal,
      );
      const normalizedResponse = kind === 'preflight'
        ? normalizePreflightAiReview(rawResponse, request)
        : rawResponse;
      const review = validate(normalizedResponse, request);
      return {
        status: 'completed',
        provider: provider.id,
        model: typeof provider.modelFor === 'function' ? provider.modelFor(kind) : undefined,
        review,
      };
    } catch (error) {
      lastError = toAiReviewError(error);
      if (!lastError.retryable || attempt >= maxRetries) break;
    }
  }
  throw lastError;
}

async function reviewWithFallback(kind, request, deterministicResult, options = {}) {
  try {
    const aiReview = await runAiReview(kind, request, options);
    return { status: 'completed', deterministicResult, aiReview, warning: null };
  } catch (error) {
    return {
      status: 'failed',
      deterministicResult,
      aiReview: null,
      warning: publicAiReviewError(error),
    };
  }
}

module.exports = {
  DEFAULT_MAX_PAYLOAD_BYTES,
  HARD_MAX_PAYLOAD_BYTES,
  reviewWithFallback,
  runAiReview,
};
