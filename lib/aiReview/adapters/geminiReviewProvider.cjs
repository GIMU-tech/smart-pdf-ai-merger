'use strict';

const { AiReviewError } = require('../errors.cjs');
const { compareAiReviewJsonSchema, preflightAiReviewJsonSchema } = require('../responseValidation.cjs');
const { extractJsonObject, postJson, reviewImages, reviewInstruction, reviewPayload } = require('./providerTransport.cjs');

function createGeminiReviewProvider({ apiKey, compareModel, preflightModel, baseUrl, fetchImpl }) {
  const root = String(baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  async function review(kind, input, options = {}) {
    const model = kind === 'comparison' ? compareModel : preflightModel;
    if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
    const schema = kind === 'comparison' ? compareAiReviewJsonSchema : preflightAiReviewJsonSchema;
    const images = reviewImages(input);
    const data = await postJson({
      url: `${root}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'x-goog-api-key': apiKey },
      signal: options.signal,
      fetchImpl,
      body: {
        systemInstruction: { parts: [{ text: reviewInstruction(kind) }] },
        contents: [{ role: 'user', parts: [
          { text: reviewPayload(kind, input) },
          ...images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } })),
        ] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
      },
    });
    const text = data.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('');
    return extractJsonObject(text);
  }
  return {
    id: 'gemini',
    modelFor: kind => kind === 'comparison' ? compareModel : preflightModel,
    reviewComparison: (input, options) => review('comparison', input, options),
    reviewPreflight: (input, options) => review('preflight', input, options),
  };
}

module.exports = { createGeminiReviewProvider };
