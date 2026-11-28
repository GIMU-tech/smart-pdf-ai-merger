import assert from 'node:assert/strict';
import type { ExtractedPdfText } from '../preflight/preflightTypes';
import {
  runWholeDocumentComparison,
  suppressWholePageTranslationFindings,
  unresolvedComparisonRoutingCandidates,
  type ComparisonAiFinding,
} from './comparisonDocumentReview';
import type { ComparisonPairReviewPackage } from './comparisonReviewPackage';

function fakeFile(name: string): File {
  return Object.assign(new Blob(['%PDF-1.7\nfake'], { type: 'application/pdf' }), { name }) as File;
}

const extracted: ExtractedPdfText = {
  pageCount: 1,
  pages: [{
    page: 1,
    text: '70W',
    normalizedText: '70W',
    evidence: {
      id: 'evidence_page_001',
      kind: 'native-text',
      page: 1,
      text: '70W',
      normalizedText: '70W',
      confidence: 1,
      sourceDiffIds: [],
    },
  }],
  ocr: { status: 'not-needed', pages: [], warnings: [] },
};

const reviewPackage: ComparisonPairReviewPackage = {
  request: {
    schemaVersion: 1,
    promptVersion: 2,
    policy: 'recall-first',
    pageCountBefore: 1,
    pageCountAfter: 1,
    evidenceIds: ['pair_page_001'],
  },
  manifest: {
    schemaVersion: 1,
    packageId: 'comparison_package_001',
    beforeFileName: 'before.pdf',
    afterFileName: 'after.pdf',
    pageCountBefore: 1,
    pageCountAfter: 1,
    renderDpi: 150,
    jpegQuality: 0.65,
    beforePdfBytes: 0,
    afterPdfBytes: 0,
    beforeImageBytes: 0,
    afterImageBytes: 0,
    evidenceBytes: 20,
    detailImageBytes: 0,
    detailImageCount: 0,
    detailRegions: [],
    visualDiffRegionCount: 0,
    visualChangedPages: [],
    modelRouting: {
      initialModel: 'gpt-5.6-sol',
      reasoningEffort: 'high',
      reasons: ['test-risk'],
      mustExplainRegions: [],
    },
    combinedBytes: 20,
    localHintCount: 1,
    pageAlignments: [{
      page: 1,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: 0,
      inlierAnchors: 0,
      confidence: 0,
      method: 'none',
      reason: 'insufficient-anchors',
    }],
  },
  evidence: new Blob([JSON.stringify({ schemaVersion: 1, pages: [] })], { type: 'application/json' }),
  beforePageImages: [],
  afterPageImages: [],
  detailImages: [],
  alignments: [],
};

const calls: string[] = [];
let postProvider = '';
let postModel = '';
let postEffort = '';
const fetchMock: typeof fetch = async (input, init) => {
  const url = String(input);
  calls.push(url);
  if (url.endsWith('/ai-review/comparison-package')) {
    const form = init?.body as FormData;
    postProvider = String(form.get('provider'));
    postModel = String(form.get('model'));
    postEffort = String(form.get('reasoningEffort'));
    return new Response(JSON.stringify({ status: 'queued', jobId: 'compare_job_1234567890123456' }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({
    status: 'completed',
    provider: 'codex_bridge',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'medium',
    usage: { totalTokens: 4321, estimated: true },
    review: {
      schemaVersion: 1,
      findings: [{
        id: 'finding_001',
        category: 'number',
        severity: 'critical',
        pageBefore: 1,
        pageAfter: 1,
        beforeText: '70W',
        afterText: '65W',
        bboxBefore: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
        bboxAfter: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
        description: '정격 출력 변경',
        suggestedDisposition: 'fix_required',
        confidence: 0.99,
        evidenceIds: ['pair_page_001'],
      }],
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const result = await runWholeDocumentComparison({
  beforeFile: fakeFile('before.pdf'),
  afterFile: fakeFile('after.pdf'),
  localResults: [],
  provider: 'codex_bridge',
}, {
  baseUrl: 'https://pdf.test',
  fetch: fetchMock,
  extractText: async () => extracted,
  buildPackage: async () => reviewPackage,
  sleep: async () => undefined,
});

assert.equal(postProvider, 'codex_bridge');
assert.equal(postModel, 'gpt-5.6-sol');
assert.equal(postEffort, 'high');
assert.deepEqual(calls, [
  'https://pdf.test/ai-review/comparison-package',
  'https://pdf.test/ai-review/comparison-package/compare_job_1234567890123456',
]);
assert.equal(result.provider, 'codex_bridge');
assert.equal(result.model, 'gpt-5.6-sol');
assert.equal(result.reasoningEffort, 'medium');
assert.equal(result.findings[0].afterText, '65W');
assert.equal(result.usage?.totalTokens, 4321);
assert.equal(result.packageSummary.renderDpi, 150);
assert.equal(result.routing.initialModel, 'gpt-5.6-sol');
assert.equal(result.routing.escalated, false);

const alignmentManifest: ComparisonPairReviewPackage['manifest'] = {
  ...reviewPackage.manifest,
  pageAlignments: [{
    page: 1,
    applied: true,
    offsetX: -0.0142,
    offsetY: 0,
    matchedAnchors: 4,
    inlierAnchors: 4,
    confidence: 0.99,
    method: 'text-anchors',
    reason: 'translation-detected',
  }],
};
const translationCandidates: ComparisonAiFinding[] = [
  {
    id: 'layout_whole_page_001', category: 'layout', severity: 'low', pageBefore: 1, pageAfter: 1,
    beforeText: '', afterText: '', bboxBefore: { x: 0.02, y: 0.01, width: 0.94, height: 0.92 }, bboxAfter: { x: 0.02, y: 0.01, width: 0.94, height: 0.92 },
    description: '전체 대지가 오른쪽으로 이동했습니다.', suggestedDisposition: 'likely_nuisance', confidence: 0.99, evidenceIds: ['pair_page_001'],
  },
  {
    id: 'layout_small_001', category: 'layout', severity: 'low', pageBefore: 1, pageAfter: 1,
    beforeText: '', afterText: '', bboxBefore: { x: 0.2, y: 0.3, width: 0.12, height: 0.08 }, bboxAfter: { x: 0.2, y: 0.3, width: 0.12, height: 0.08 },
    description: '작은 아이콘 위치가 바뀌었습니다.', suggestedDisposition: 'likely_nuisance', confidence: 0.8, evidenceIds: ['pair_page_001'],
  },
  {
    id: 'number_001', category: 'number', severity: 'critical', pageBefore: 1, pageAfter: 1,
    beforeText: '70W', afterText: '65W', bboxBefore: { x: 0.2, y: 0.4, width: 0.1, height: 0.04 }, bboxAfter: { x: 0.2, y: 0.4, width: 0.1, height: 0.04 },
    description: '정격 출력이 변경되었습니다.', suggestedDisposition: 'fix_required', confidence: 0.99, evidenceIds: ['pair_page_001'],
  },
];
const suppressed = suppressWholePageTranslationFindings(translationCandidates, alignmentManifest);
assert.equal(suppressed.suppressedCount, 1);
assert.deepEqual(suppressed.findings.map(item => item.id), ['layout_small_001', 'number_001']);

const routingCandidate = {
  id: 'candidate_copy_001',
  page: 1,
  label: '문자 불일치 후보: OLD COPY → NEW COPY',
  bbox: { x: 0.6, y: 0.6, width: 0.18, height: 0.08 },
  kind: 'text-mismatch' as const,
};
assert.equal(unresolvedComparisonRoutingCandidates([routingCandidate], translationCandidates).length, 1);
assert.equal(unresolvedComparisonRoutingCandidates([routingCandidate], [{
  id: 'copy_cover_001', category: 'copy', severity: 'low', pageBefore: 1, pageAfter: 1,
  beforeText: 'OLD COPY', afterText: 'NEW COPY',
  bboxBefore: { x: 0.6, y: 0.6, width: 0.18, height: 0.08 },
  bboxAfter: { x: 0.6, y: 0.6, width: 0.18, height: 0.08 },
  description: '문구 변경', suggestedDisposition: 'review', confidence: 0.95, evidenceIds: ['pair_page_001'],
}]).length, 0);

const lunaPackage: ComparisonPairReviewPackage = {
  ...reviewPackage,
  manifest: {
    ...reviewPackage.manifest,
    modelRouting: {
      initialModel: 'gpt-5.6-luna',
      reasoningEffort: 'high',
      reasons: [],
      mustExplainRegions: [routingCandidate],
    },
  },
};
const routedModels: string[] = [];
const routedFetch: typeof fetch = async (_input, init) => {
  const form = init?.body as FormData;
  const model = String(form.get('model'));
  routedModels.push(model);
  const isSol = model === 'gpt-5.6-sol';
  return new Response(JSON.stringify({
    status: 'completed',
    provider: 'codex_bridge',
    model,
    reasoningEffort: 'high',
    usage: { totalTokens: isSol ? 200 : 100, estimated: true },
    review: {
      schemaVersion: 1,
      findings: isSol ? [{
        id: 'copy_after_escalation', category: 'copy', severity: 'low', pageBefore: 1, pageAfter: 1,
        beforeText: 'OLD COPY', afterText: 'NEW COPY',
        bboxBefore: { x: 0.6, y: 0.6, width: 0.18, height: 0.08 },
        bboxAfter: { x: 0.6, y: 0.6, width: 0.18, height: 0.08 },
        description: '문구 변경', suggestedDisposition: 'review', confidence: 0.99, evidenceIds: ['pair_page_001'],
      }] : [],
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const escalatedResult = await runWholeDocumentComparison({
  beforeFile: fakeFile('before.pdf'),
  afterFile: fakeFile('after.pdf'),
  localResults: [],
  provider: 'codex_bridge',
}, {
  baseUrl: 'https://pdf.test',
  fetch: routedFetch,
  extractText: async () => extracted,
  buildPackage: async () => lunaPackage,
  sleep: async () => undefined,
});
assert.deepEqual(routedModels, ['gpt-5.6-luna', 'gpt-5.6-sol']);
assert.equal(escalatedResult.model, 'gpt-5.6-sol');
assert.equal(escalatedResult.routing.escalated, true);
assert.equal(escalatedResult.routing.unresolvedBeforeEscalation, 1);
assert.equal(escalatedResult.routing.remainingUnresolved, 0);
assert.equal(escalatedResult.usage?.totalTokens, 300);

console.log('comparisonDocumentReview.verify: model routing, LUNA-to-SOL escalation, polling, usage and translation suppression ok');
