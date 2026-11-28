'use strict';

const { stableId } = require('./evidencePayload.cjs');

function createMockReviewProvider(options = {}) {
  const comparisonResponse = options.comparisonResponse;
  const preflightResponse = options.preflightResponse;
  return {
    id: 'mock',
    modelFor: () => 'deterministic-mock-v1',
    async reviewComparison(input) {
      if (typeof comparisonResponse === 'function') return comparisonResponse(input);
      if (comparisonResponse) return comparisonResponse;
      const firstEvidence = input.bundle.evidence[0];
      const firstDiffId = input.bundle.references.diffIds[0];
      const firstReviewItemId = input.bundle.references.reviewItemIds[0];
      if (!firstEvidence || (!firstDiffId && !firstReviewItemId)) return { schemaVersion: 1, decisions: [] };
      return {
        schemaVersion: 1,
        decisions: [{
          id: stableId('decision', { evidenceId: firstEvidence.id, firstDiffId, firstReviewItemId }),
          action: 'keep',
          relatedDiffIds: firstDiffId ? [firstDiffId] : [],
          relatedReviewItemIds: firstReviewItemId ? [firstReviewItemId] : [],
          evidenceIds: [firstEvidence.id],
          severity: 'medium',
          category: 'copy',
          title: 'Mock comparison review',
          description: 'Deterministic mock decision for contract verification.',
          confidence: 1,
          requiresHumanReview: false,
        }],
      };
    },
    async reviewPreflight(input) {
      if (typeof preflightResponse === 'function') return preflightResponse(input);
      if (preflightResponse) return preflightResponse;
      const firstEvidence = input.bundle.evidence[0];
      if (!firstEvidence) return { schemaVersion: 1, findings: [] };
      return {
        schemaVersion: 1,
        findings: [{
          id: stableId('finding', { evidenceId: firstEvidence.id }),
          source: 'ai',
          status: 'review',
          severity: 'low',
          page: firstEvidence.page,
          evidenceIds: [firstEvidence.id],
          description: 'Deterministic mock finding for contract verification.',
          confidence: 1,
        }],
      };
    },
  };
}

module.exports = { createMockReviewProvider };
