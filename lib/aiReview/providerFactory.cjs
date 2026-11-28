'use strict';

const { AiReviewError } = require('./errors.cjs');
const { REVIEW_PROVIDER_IDS, assertReviewProvider } = require('./providerTypes.cjs');
const { createMockReviewProvider } = require('./mockReviewProvider.cjs');
const { createOpenAiReviewProvider } = require('./adapters/openaiReviewProvider.cjs');
const { createAnthropicReviewProvider } = require('./adapters/anthropicReviewProvider.cjs');
const { createGeminiReviewProvider } = require('./adapters/geminiReviewProvider.cjs');
const { createNvidiaReviewProvider } = require('./adapters/nvidiaReviewProvider.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('./defaults.cjs');

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function createAiReviewProvider(options = {}) {
  const env = options.env || process.env;
  const providerId = clean(options.providerId || env.AI_REVIEW_PROVIDER).toLowerCase();
  if (!providerId || !REVIEW_PROVIDER_IDS.includes(providerId)) {
    throw new AiReviewError('ai_review.not_configured');
  }
  if (providerId === 'mock') {
    if (!options.allowMock) throw new AiReviewError('ai_review.not_configured');
    return assertReviewProvider(createMockReviewProvider(options.mockResponses));
  }

  const common = {
    compareModel: clean(env.AI_COMPARE_MODEL),
    preflightModel: clean(env.AI_PREFLIGHT_MODEL),
    fetchImpl: options.fetchImpl || globalThis.fetch,
  };
  const factories = {
    openai: () => createOpenAiReviewProvider({
      ...common,
      compareModel: common.compareModel || DEFAULT_OPENAI_REVIEW_MODEL,
      preflightModel: common.preflightModel || DEFAULT_OPENAI_REVIEW_MODEL,
      compareReasoningEffort: clean(env.AI_COMPARE_REASONING_EFFORT) || DEFAULT_REVIEW_REASONING_EFFORT,
      preflightReasoningEffort: clean(env.AI_PREFLIGHT_REASONING_EFFORT) || DEFAULT_REVIEW_REASONING_EFFORT,
      apiKey: clean(env.OPENAI_API_KEY),
      baseUrl: clean(env.OPENAI_AI_REVIEW_BASE_URL),
    }),
    anthropic: () => createAnthropicReviewProvider({
      ...common,
      apiKey: clean(env.ANTHROPIC_API_KEY),
      baseUrl: clean(env.ANTHROPIC_AI_REVIEW_BASE_URL),
    }),
    gemini: () => createGeminiReviewProvider({
      ...common,
      apiKey: clean(env.GEMINI_API_KEY),
      baseUrl: clean(env.GEMINI_AI_REVIEW_BASE_URL),
    }),
    nvidia: () => createNvidiaReviewProvider({
      ...common,
      apiKey: clean(env.NVIDIA_AI_REVIEW_API_KEY) || clean(env.NVIDIA_NIM_API_KEY),
      baseUrl: clean(env.NVIDIA_AI_REVIEW_BASE_URL) || clean(env.NVIDIA_NIM_BASE_URL),
    }),
  };
  const keyByProvider = {
    openai: clean(env.OPENAI_API_KEY),
    anthropic: clean(env.ANTHROPIC_API_KEY),
    gemini: clean(env.GEMINI_API_KEY),
    nvidia: clean(env.NVIDIA_AI_REVIEW_API_KEY) || clean(env.NVIDIA_NIM_API_KEY),
  };
  if (!keyByProvider[providerId]
    || (providerId !== 'openai' && !common.compareModel && !common.preflightModel)) {
    throw new AiReviewError('ai_review.not_configured');
  }
  return assertReviewProvider(factories[providerId]());
}

module.exports = { createAiReviewProvider };
