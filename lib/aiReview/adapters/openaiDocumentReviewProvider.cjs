'use strict';

const { AiReviewError } = require('../errors.cjs');
const { preflightAiReviewJsonSchema } = require('../responseValidation.cjs');
const { extractJsonObject, postJson } = require('./providerTransport.cjs');
const { fullDocumentReviewInstructions, fullDocumentReviewPayload } = require('../documentReviewPrompt.cjs');
const { DEFAULT_REVIEW_REASONING_EFFORT } = require('../defaults.cjs');

function dataUrl(mimeType, bytes) {
  return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
}

function createOpenAiDocumentReviewProvider({ apiKey, model, baseUrl, fetchImpl, reasoningEffort = DEFAULT_REVIEW_REASONING_EFFORT }) {
  const endpoint = `${String(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/responses`;
  if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
  return {
    id: 'openai',
    model,
    async reviewPackage(input, options = {}) {
      const data = await postJson({
        url: endpoint,
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: options.signal,
        fetchImpl,
        body: {
          model,
          reasoning: { effort: reasoningEffort },
          instructions: fullDocumentReviewInstructions(),
          input: [{
            role: 'user',
            content: [
              {
                type: 'input_file',
                filename: 'document-review.pdf',
                file_data: dataUrl('application/pdf', input.reviewPdf),
                detail: 'high',
              },
              {
                type: 'input_file',
                filename: 'document-text.json',
                file_data: dataUrl('application/json', input.textEvidence),
              },
              { type: 'input_text', text: fullDocumentReviewPayload(input.request, input.manifest) },
            ],
          }],
          text: {
            format: {
              type: 'json_schema',
              name: 'preflight_document_review',
              strict: true,
              schema: preflightAiReviewJsonSchema,
            },
          },
        },
      });
      const text = data.output_text
        || data.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text;
      return extractJsonObject(text);
    },
  };
}

module.exports = { createOpenAiDocumentReviewProvider };

