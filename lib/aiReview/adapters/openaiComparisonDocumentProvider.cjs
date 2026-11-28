'use strict';

const { AiReviewError } = require('../errors.cjs');
const { comparisonDocumentReviewJsonSchema } = require('../comparisonDocumentContract.cjs');
const { extractJsonObject, postJson } = require('./providerTransport.cjs');
const { comparisonDocumentInstructions, comparisonDocumentPayload } = require('../comparisonDocumentPrompt.cjs');
const { DEFAULT_OPENAI_REVIEW_MODEL, DEFAULT_REVIEW_REASONING_EFFORT } = require('../defaults.cjs');

function dataUrl(mimeType, bytes) {
  return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  return {
    inputTokens: number(usage.input_tokens),
    cachedInputTokens: number(usage.input_tokens_details?.cached_tokens),
    outputTokens: number(usage.output_tokens),
    reasoningTokens: number(usage.output_tokens_details?.reasoning_tokens),
    totalTokens: number(usage.total_tokens),
    estimated: false,
  };
}

function createOpenAiComparisonDocumentProvider({
  apiKey,
  model = DEFAULT_OPENAI_REVIEW_MODEL,
  baseUrl,
  fetchImpl,
  reasoningEffort = DEFAULT_REVIEW_REASONING_EFFORT,
}) {
  const endpoint = `${String(baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/responses`;
  if (!apiKey || !model) throw new AiReviewError('ai_review.not_configured');
  return {
    id: 'openai',
    model,
    reasoningEffort,
    async reviewPackage(input, options = {}) {
      const evidenceText = Buffer.from(input.evidence).toString('utf8').replace(/^\uFEFF/, '');
      const pairedImages = [];
      const maxPages = Math.max(input.beforePageImages.length, input.afterPageImages.length);
      for (let index = 0; index < maxPages; index += 1) {
        const before = input.beforePageImages[index];
        const after = input.afterPageImages[index];
        if (before) {
          pairedImages.push({ type: 'input_text', text: `BEFORE page ${index + 1}` });
          pairedImages.push({ type: 'input_image', image_url: dataUrl(before.mimeType, before.buffer), detail: 'high' });
        }
        if (after) {
          pairedImages.push({ type: 'input_text', text: `AFTER page ${index + 1}${input.manifest?.pageAlignments?.[index]?.applied ? ' (translation-aligned to BEFORE)' : ''}` });
          pairedImages.push({ type: 'input_image', image_url: dataUrl(after.mimeType, after.buffer), detail: 'high' });
        }
      }
      for (let index = 0; index < (input.detailImages || []).length; index += 1) {
        const detail = input.detailImages[index];
        pairedImages.push({ type: 'input_text', text: `PRINT DETAIL ${index + 1}: ${detail.name}` });
        pairedImages.push({ type: 'input_image', image_url: dataUrl(detail.mimeType, detail.buffer), detail: 'high' });
      }
      const data = await postJson({
        url: endpoint,
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: options.signal,
        fetchImpl,
        body: {
          model,
          reasoning: { effort: reasoningEffort },
          instructions: comparisonDocumentInstructions(),
          input: [{
            role: 'user',
            content: [
              ...pairedImages,
              { type: 'input_text', text: `COMPARISON_EVIDENCE_JSON\n${evidenceText}` },
              { type: 'input_text', text: comparisonDocumentPayload(input.request, input.manifest) },
            ],
          }],
          text: {
            format: {
              type: 'json_schema',
              name: 'comparison_document_review',
              strict: true,
              schema: comparisonDocumentReviewJsonSchema,
            },
          },
        },
      });
      const text = data.output_text
        || data.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text;
      return { review: extractJsonObject(text), usage: normalizeUsage(data.usage) };
    },
  };
}

module.exports = { createOpenAiComparisonDocumentProvider, normalizeUsage };
