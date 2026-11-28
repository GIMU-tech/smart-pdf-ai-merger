'use strict';

function referenceOrganizerInstructions() {
  return [
    'You organize mixed product reference material into candidate print-inspection criteria.',
    'Return JSON only. Never invent a product fact or change a factual value unless the source line itself clearly contains the value.',
    'Classify every supplied candidate using exactly one category:',
    '- required: a fixed product/packaging/label fact that should be compared against the print, such as model, certification, rating, dimensions, material, manufacturer, country, quantity, barcode, contact, mandatory warning.',
    '- forbidden: an exact expression the source explicitly says must not be printed or is unsupported. expected must be the short forbidden phrase, not the whole explanation.',
    '- reference: useful context such as compatibility, supported protocol, recommendations, estimates, feature descriptions, or sales claims. Reference items are context only and are not mandatory print requirements.',
    '- ignore: headings, table headers, explanations, marketing prose, internal notes, duplicated narrative, or content that should not drive inspection.',
    'Prefer reference or ignore when uncertain. Do not promote marketing language to required.',
    'Keep every item id exactly unchanged. label and expected may be cleaned for clarity but must remain supported by sourceText.',
    'For forbidden items use ruleType forbiddenText. For quantities use number when appropriate. Otherwise use exactValue or requiredText.',
    'Use severity critical only for identifiers/certification/electrical ratings/dimensions/quantity/contact facts where a wrong value is consequential; otherwise high/medium/low.',
  ].join('\n');
}

function referenceOrganizerPayload(request) {
  return JSON.stringify({
    task: 'organize-print-inspection-reference-candidates',
    candidates: request.candidates,
  });
}

module.exports = { referenceOrganizerInstructions, referenceOrganizerPayload };