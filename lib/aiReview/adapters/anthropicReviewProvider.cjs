'use strict';

const { AiReviewError } = require('../errors.cjs');
const { compareAiReviewJsonSchema, preflightAiReviewJsonSchema } = require('../responseValidation.cjs');
const { extractJsonObject, postJson, reviewImages, reviewInstruction, reviewPayload } = require('./providerTransport.cjs');

function createAnthropicReviewProvider({ apiKey, compareModel, preflightModel, baseUrl, fetchImpl }) {
  const endpoint = `${String(baseUrl || 'https://api.anthropic.com/v1').replace(/\/$/, '')}/messages`;
  async function review(kind, input, options = {}) {
    const model = kind === 'comparison' ? compareModel : preflightModel;
    if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
    const schema = kind === 'comparison' ? compareAiReviewJsonSchema : preflightAiReviewJsonSchema;
    const images = reviewImages(input);
    const toolName = `${kind}_review`;
    const data = await postJson({
      url: endpoint,
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      signal: options.signal,
      fetchImpl,
      body: {
        model,
        max_tokens: 4096,
        system: reviewInstruction(kind),
        messages: [{ role: 'user', content: [
          { type: 'text', text: reviewPayload(kind, input) },
          ...images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.base64 } })),
        ] }],
        tools: [{ name: toolName, description: 'Return the validated review.', input_schema: schema }],
        tool_choice: { type: 'tool', name: toolName },
      },
    });
    const toolUse = data.content?.find(item => item.type === 'tool_use' && item.name === toolName);
    return extractJsonObject(toolUse?.input);
  }
  return {
    id: 'anthropic',
    modelFor: kind => kind === 'comparison' ? compareModel : preflightModel,
    reviewComparison: (input, options) => review('comparison', input, options),
    reviewPreflight: (input, options) => review('preflight', input, options),
  };
}

module.exports = { createAnthropicReviewProvider };
