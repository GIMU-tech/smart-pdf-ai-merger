'use strict';

const { AiReviewError } = require('../errors.cjs');
const { compareAiReviewJsonSchema, preflightAiReviewJsonSchema } = require('../responseValidation.cjs');
const { extractJsonObject, postJson, reviewImages, reviewInstruction, reviewPayload } = require('./providerTransport.cjs');

function createOpenAiReviewProvider({
  apiKey,
  compareModel,
  preflightModel,
  baseUrl,
  fetchImpl,
  compareReasoningEffort = 'medium',
  preflightReasoningEffort = 'medium',
}) {
  const endpoint = `${String(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/responses`;
  async function review(kind, input, options = {}) {
    const model = kind === 'comparison' ? compareModel : preflightModel;
    const reasoningEffort = kind === 'comparison' ? compareReasoningEffort : preflightReasoningEffort;
    if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
    const schema = kind === 'comparison' ? compareAiReviewJsonSchema : preflightAiReviewJsonSchema;
    const images = reviewImages(input);
    const data = await postJson({
      url: endpoint,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: options.signal,
      fetchImpl,
      body: {
        model,
        reasoning: { effort: reasoningEffort },
        instructions: reviewInstruction(kind),
        input: [{ role: 'user', content: [
          { type: 'input_text', text: reviewPayload(kind, input) },
          ...images.map(image => ({ type: 'input_image', image_url: image.dataUrl, detail: 'high' })),
        ] }],
        text: { format: { type: 'json_schema', name: `${kind}_review`, strict: true, schema } },
      },
    });
    const text = data.output_text
      || data.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text;
    return extractJsonObject(text);
  }
  return {
    id: 'openai',
    modelFor: kind => kind === 'comparison' ? compareModel : preflightModel,
    reviewComparison: (input, options) => review('comparison', input, options),
    reviewPreflight: (input, options) => review('preflight', input, options),
  };
}

module.exports = { createOpenAiReviewProvider };
