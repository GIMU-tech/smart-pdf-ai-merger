'use strict';

const { AiReviewError } = require('../errors.cjs');
const { compareAiReviewJsonSchema, preflightAiReviewJsonSchema } = require('../responseValidation.cjs');
const { extractJsonObject, postJson, reviewImages, reviewInstruction, reviewPayload } = require('./providerTransport.cjs');

function createNvidiaReviewProvider({ apiKey, compareModel, preflightModel, baseUrl, fetchImpl }) {
  const endpoint = `${String(baseUrl || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '')}/chat/completions`;
  async function review(kind, input, options = {}) {
    const model = kind === 'comparison' ? compareModel : preflightModel;
    if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
    const schema = kind === 'comparison' ? compareAiReviewJsonSchema : preflightAiReviewJsonSchema;
    const images = reviewImages(input);
    const content = [
      ...images.flatMap(image => [
        { type: 'text', text: `PDF page ${image.page}:` },
        { type: 'image_url', image_url: { url: image.dataUrl } },
      ]),
      { type: 'text', text: `${reviewPayload(kind, input)}\nRequired output JSON schema:\n${JSON.stringify(schema)}` },
    ];
    const data = await postJson({
      url: endpoint,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: options.signal,
      fetchImpl,
      body: {
        model,
        messages: [
          { role: 'system', content: reviewInstruction(kind) },
          { role: 'user', content },
        ],
        // Nemotron Omni enables long reasoning by default. Document preflight needs
        // a short, schema-bound answer, so use NVIDIA's documented instruct mode.
        temperature: 0.2,
        top_k: 1,
        max_tokens: 2048,
        chat_template_kwargs: { enable_thinking: false },
        response_format: { type: 'json_object' },
      },
    });
    return extractJsonObject(data.choices?.[0]?.message?.content);
  }
  return {
    id: 'nvidia',
    modelFor: kind => kind === 'comparison' ? compareModel : preflightModel,
    reviewComparison: (input, options) => review('comparison', input, options),
    reviewPreflight: (input, options) => review('preflight', input, options),
  };
}

module.exports = { createNvidiaReviewProvider };
