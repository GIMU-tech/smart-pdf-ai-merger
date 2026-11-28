'use strict';

const { AiReviewError } = require('../errors.cjs');

function extractJsonObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') throw new AiReviewError('ai_review.invalid_response');
  const trimmed = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch (error) {
    throw new AiReviewError('ai_review.invalid_response', { cause: error });
  }
}

async function readSafeJson(response) {
  try {
    return await response.json();
  } catch (error) {
    throw new AiReviewError('ai_review.invalid_response', { cause: error });
  }
}

function mapHttpStatus(status) {
  if (status === 408 || status === 504) return new AiReviewError('ai_review.timeout');
  if (status === 429) return new AiReviewError('ai_review.rate_limited');
  return new AiReviewError('ai_review.upstream_error', { retryable: status >= 500 });
}

async function postJson({ url, headers, body, signal, fetchImpl }) {
  if (typeof fetchImpl !== 'function') throw new AiReviewError('ai_review.not_configured');
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    throw new AiReviewError('ai_review.upstream_error', { cause: error });
  }
  if (!response?.ok) throw mapHttpStatus(Number(response?.status) || 502);
  return readSafeJson(response);
}

function reviewInstruction(kind) {
  const contract = kind === 'comparison'
    ? 'Only classify existing differences. Every decision must reference existing evidenceIds and diffIds or reviewItemIds.'
    : 'Only review supplied profile rules and evidence. A new observation without a ruleId must use status review, never fail.';
  return [
    'You are the primary independent document inspector. Return only the requested JSON schema.',
    'Do not invent coordinates, source text, IDs, rules, or document facts.',
    'For preflight review, inspect every visible part of the supplied page image independently from any local rule result, using OCR evidence only as a reading aid.',
    'For Korean copy, reconstruct and judge the complete sentence in context. Check spelling, spacing, swapped or missing syllables, grammatical particles, dependent nouns, compound nouns, English typos, numbers, units, repeated copy, contextual contradictions, and visually suspicious omissions together.',
    'Never infer that a space is wrong merely because either adjacent Korean token is one syllable. In particular, expressions such as "사용 시", "폐기 시", "작동 중", "중 이상", "및 기능", "시 제품", "링 거치대", and product-name boundaries must not be concatenated without clear linguistic evidence.',
    'A spacing correction changes whitespace only, so foundText and expectedText must become identical after all whitespace is removed. A spelling correction changes one or more actual characters. Do not confuse these categories.',
    'Detect a clearly broken word such as "제품문 의" -> "제품문의" only after checking the whole sentence and the visible image. Do not generalize that example into joining every one-syllable token.',
    'For every Korean spelling or spacing issue, return the exact short foundText from the page and a corrected expectedText. If context is insufficient or both forms are acceptable style choices, omit the finding instead of guessing.',
    'The policy may contain localCandidates. They are non-authoritative review hints, not answers. Check every candidate against the complete sentence and page image; return a finding only when the correction is linguistically valid, discard false candidates, and continue searching for issues not listed in the candidates.',
    'When the same label or panel is repeated on one page, compare the copies character by character and report inconsistent text.',
    'The evidence may contain layout regions. Preserve each region text exactly when judging spacing.',
    'A region marked uniform-tracking has evenly separated design lettering: use compactText for spelling and meaning, but do not report the uniform visual spaces alone as an error.',
    'A region marked irregular has uneven internal gaps: inspect both its exact text and compactText, and report a likely spacing error such as "제품문 의" -> "제품문의" when context supports it.',
    'Do not flag identical units or words when they belong to different table columns such as N.W and G.W.',
    'Create one finding per issue. foundText and expectedText must be short exact excerpts, not the full page text. Never copy a local candidate without independently validating it.',
    'Write descriptions and suggested fixes in Korean. Treat OCR uncertainty as review, never as a confirmed error.',
    'Use unique safe IDs such as ai_finding_001 and copy evidenceIds and ruleIds exactly from the supplied bundle.',
    contract,
  ].join(' ');
}

function reviewPayload(kind, input) {
  return JSON.stringify({
    schemaVersion: input.schemaVersion,
    promptVersion: input.promptVersion,
    reviewType: kind,
    profileId: input.profileId,
    profile: kind === 'preflight' ? input.profile : undefined,
    policy: input.policy,
    bundle: input.bundle,
    pageImagePages: Array.isArray(input.pageImages) ? input.pageImages.map(image => image.page) : [],
  });
}

function reviewImages(input) {
  if (!Array.isArray(input.pageImages)) return [];
  return input.pageImages.map(image => ({
    page: image.page,
    mimeType: image.mimeType,
    dataUrl: image.dataUrl,
    base64: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1),
  }));
}

module.exports = {
  extractJsonObject,
  postJson,
  reviewInstruction,
  reviewImages,
  reviewPayload,
};
