'use strict';

const { reviewInstruction, reviewPayload } = require('./adapters/providerTransport.cjs');

function fullDocumentReviewInstructions() {
  return [
    reviewInstruction('preflight'),
    'This is a whole-document review. Inspect every page before concluding that the document has no issues.',
    'First review each page independently, then compare repeated labels, contact details, model names, numbers, units, warnings, and terminology across all pages.',
    'The rendered PDF is the visual source. The text evidence file is a reading and location aid. If they conflict, report uncertainty rather than silently choosing one.',
    'Do not let local rule findings or local candidates limit the review scope. Find spelling, spacing, typo, grammar, missing copy, factual inconsistency, and cross-page inconsistency independently.',
    'If reviewRequest.policy.referenceContext is present, treat it only as non-mandatory product context for contradiction or consistency checks. Do not report a finding merely because referenceContext text is absent from the print, and do not treat it as a required rule unless the same fact is also present in profile.rules.',
    'Decorative tracking is not a Korean spacing error. Judge the complete phrase and visible design context before suggesting whitespace changes.',
    'Return findings only. Do not return a transcript, summary prose, markdown, or code fences.',
  ].join(' ');
}

function fullDocumentReviewPayload(request, manifest) {
  return JSON.stringify({
    task: 'whole-document-print-preflight-review',
    manifest,
    reviewRequest: JSON.parse(reviewPayload('preflight', request)),
  });
}

module.exports = { fullDocumentReviewInstructions, fullDocumentReviewPayload };

