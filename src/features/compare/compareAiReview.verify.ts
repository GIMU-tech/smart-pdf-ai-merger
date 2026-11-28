import assert from 'node:assert/strict';
import { reviewComparisonResults, stabilizeCompareResults } from './compareAiReview';

const rawResults = [{
  page: 1,
  diffs: [
    { type: 'number_changed', severity: 'critical', desc: '가격 19,500원에서 29,500원으로 변경', before: '19,500원', after: '29,500원', bbox: { x: 1, y: 2, width: 3, height: 4 } },
    { type: 'design_changed', severity: 'low', desc: '미세 픽셀 노이즈', bbox: { x: 10, y: 20, width: 3, height: 4 } },
    { type: 'spacing_changed', severity: 'low', desc: '낮은 신뢰도 여백 변화', bbox: { x: 30, y: 40, width: 3, height: 4 } },
  ],
  reviewItems: [
    { id: 'legacy-number', category: 'spec', severity: 'critical' as const, title: '가격 변경', desc: '가격 확인', relatedDiffs: [0] },
    { id: 'legacy-noise', category: 'drawing', severity: 'low' as const, title: '픽셀 노이즈', desc: '낮은 위험', relatedDiffs: [1] },
    { id: 'legacy-low-confidence', category: 'layout', severity: 'low' as const, title: '여백 변화', desc: '확인', relatedDiffs: [2] },
  ],
  pageSummary: '세 항목',
  base64A: '',
  base64B: '',
}];

const first = stabilizeCompareResults(rawResults);
const second = stabilizeCompareResults(structuredClone(rawResults));
assert.deepEqual(first.results, second.results, '동일한 결정론적 결과의 diff/review ID는 안정적이어야 합니다.');
assert.deepEqual(first.evidence, second.evidence, '동일한 근거의 evidence ID는 안정적이어야 합니다.');

const reviewed = await reviewComparisonResults(rawResults, {
  enabled: true,
  baseUrl: 'https://review.test',
  fetch: async (_input, init) => {
    const request = JSON.parse(String(init?.body));
    const [numberItem, noiseItem, lowConfidenceItem] = request.bundle.references.reviewItemIds;
    type RequestEvidence = { text: string; sourceDiffIds: string[]; id: string };
    const diffByText = new Map<string, RequestEvidence>(request.bundle.evidence.map((evidence: RequestEvidence) => [evidence.text, evidence]));
    const numberEvidence = diffByText.get('가격 19,500원에서 29,500원으로 변경 | 19,500원 | 29,500원')!;
    const noiseEvidence = diffByText.get('미세 픽셀 노이즈')!;
    const lowConfidenceEvidence = diffByText.get('낮은 신뢰도 여백 변화')!;
    const reviewIdsByTitle = new Map(first.results[0].reviewItems!.map(item => [item.title, item.id]));
    return Response.json({
      status: 'completed', provider: 'mock', model: 'mock-v1', review: {
        schemaVersion: 1,
        decisions: [
          {
            id: 'decision_number', action: 'suppress', relatedDiffIds: numberEvidence.sourceDiffIds,
            relatedReviewItemIds: [reviewIdsByTitle.get('가격 변경') ?? numberItem], evidenceIds: [numberEvidence.id],
            severity: 'critical', category: 'number', title: '가격', description: '숫자 변경', confidence: 0.99, requiresHumanReview: false,
          },
          {
            id: 'decision_noise', action: 'suppress', relatedDiffIds: noiseEvidence.sourceDiffIds,
            relatedReviewItemIds: [reviewIdsByTitle.get('픽셀 노이즈') ?? noiseItem], evidenceIds: [noiseEvidence.id],
            severity: 'low', category: 'image', title: '노이즈', description: '시각 노이즈', confidence: 0.98, requiresHumanReview: false,
          },
          {
            id: 'decision_uncertain', action: 'suppress', relatedDiffIds: lowConfidenceEvidence.sourceDiffIds,
            relatedReviewItemIds: [reviewIdsByTitle.get('여백 변화') ?? lowConfidenceItem], evidenceIds: [lowConfidenceEvidence.id],
            severity: 'low', category: 'layout', title: '여백', description: '불확실', confidence: 0.4, requiresHumanReview: false,
          },
        ],
      },
    });
  },
});

assert.equal(reviewed.aiReview.status, 'completed');
assert.equal(reviewed.aiReview.suppressedCount, 1, '낮은 위험의 고신뢰 시각 노이즈만 suppress할 수 있습니다.');
assert.equal(reviewed.deterministicResults[0].reviewItems?.length, 3, '원본 결정론적 항목을 보존해야 합니다.');
assert.equal(reviewed.resolvedResults[0].reviewItems?.length, 2);
assert.ok(reviewed.resolvedResults[0].reviewItems?.some(item => item.title === '가격 변경'));
assert.equal(reviewed.aiReview.decisions.find(item => item.id === 'decision_number')?.action, 'keep');
assert.equal(reviewed.aiReview.decisions.find(item => item.id === 'decision_uncertain')?.requiresHumanReview, true);

const fallback = await reviewComparisonResults(rawResults, {
  enabled: true,
  fetch: async () => Response.json({ error: { code: 'ai_review.not_configured' } }, { status: 503 }),
});
assert.equal(fallback.aiReview.status, 'failed');
assert.deepEqual(fallback.resolvedResults, fallback.deterministicResults, 'AI 실패 시 기본 결과가 그대로 표시되어야 합니다.');

console.log('compareAiReview.verify: stable IDs, protected changes, low confidence and fallback ok');
