'use strict';

const ERROR_DEFINITIONS = Object.freeze({
  'ai_review.not_configured': { statusCode: 503, retryable: false, message: 'AI document review is not configured.' },
  'ai_review.timeout': { statusCode: 504, retryable: false, message: 'AI document review timed out.' },
  'ai_review.rate_limited': { statusCode: 429, retryable: true, message: 'AI document review is temporarily rate limited.' },
  'ai_review.upstream_error': { statusCode: 502, retryable: true, message: 'The AI review provider could not complete the request.' },
  'ai_review.invalid_response': { statusCode: 502, retryable: true, message: 'The AI review provider returned an invalid response.' },
  'ai_review.invalid_reference': { statusCode: 502, retryable: false, message: 'The AI review response referenced unknown evidence.' },
  'ai_review.payload_too_large': { statusCode: 413, retryable: false, message: 'The AI review payload is too large.' },
  'ai_review.invalid_input': { statusCode: 400, retryable: false, message: 'The AI review request is invalid.' },
  'ai_review.cancelled': { statusCode: 499, retryable: false, message: 'AI document review was cancelled.' },
});

class AiReviewError extends Error {
  constructor(code, options = {}) {
    const definition = ERROR_DEFINITIONS[code] || ERROR_DEFINITIONS['ai_review.upstream_error'];
    super(options.message || definition.message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'AiReviewError';
    this.code = ERROR_DEFINITIONS[code] ? code : 'ai_review.upstream_error';
    this.statusCode = options.statusCode || definition.statusCode;
    this.retryable = options.retryable ?? definition.retryable;
  }
}

function toAiReviewError(error) {
  if (error instanceof AiReviewError) return error;
  if (error && ERROR_DEFINITIONS[error.code]) return new AiReviewError(error.code, { cause: error });
  if (error?.name === 'AbortError') {
    return new AiReviewError('ai_review.cancelled', { cause: error });
  }
  return new AiReviewError('ai_review.upstream_error', { cause: error });
}

function publicAiReviewError(error) {
  const safe = toAiReviewError(error);
  return {
    code: safe.code,
    message: ERROR_DEFINITIONS[safe.code].message,
    retryable: safe.retryable,
  };
}

module.exports = {
  AiReviewError,
  ERROR_DEFINITIONS,
  publicAiReviewError,
  toAiReviewError,
};
