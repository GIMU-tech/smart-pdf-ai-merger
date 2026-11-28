'use strict';

const { AiReviewError } = require('../errors.cjs');
const { extractJsonObject, postJson } = require('./providerTransport.cjs');
const { referenceOrganizerJsonSchema } = require('../referenceOrganizerContract.cjs');
const { referenceOrganizerInstructions, referenceOrganizerPayload } = require('../referenceOrganizerPrompt.cjs');

function createOpenAiReferenceOrganizerProvider({ apiKey, model, baseUrl, fetchImpl, reasoningEffort = 'medium' }) {
  const endpoint = `${String(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/responses`;
  if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
  return {
    id: 'openai',
    model,
    async organize(request, options = {}) {
      const data = await postJson({
        url: endpoint,
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: options.signal,
        fetchImpl,
        body: {
          model,
          reasoning: { effort: reasoningEffort },
          instructions: referenceOrganizerInstructions(),
          input: [{ role: 'user', content: [{ type: 'input_text', text: referenceOrganizerPayload(request) }] }],
          text: {
            format: {
              type: 'json_schema',
              name: 'reference_organizer',
              strict: true,
              schema: referenceOrganizerJsonSchema,
            },
          },
        },
      });
      const output = data.output_text
        || data.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text;
      return extractJsonObject(output);
    },
  };
}

module.exports = { createOpenAiReferenceOrganizerProvider };