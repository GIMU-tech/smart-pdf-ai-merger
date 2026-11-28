import assert from 'node:assert/strict';
import { getCapability } from '../assistant/capabilities/capabilityRegistry';
import type { ExecutorContext, WorkflowArtifact } from '../assistant/core/capabilityTypes';
import { applyOcrConfidencePolicy, createPrintPreflightExecutor } from '../assistant/executors/printPreflightExecutor';
import { runBasicLanguageChecks } from './basicLanguageChecks';
import { createDefaultInspectionProfile } from './defaultInspectionProfile';
import { createDefaultExecutorCatalog } from '../assistant/workflow/executorCatalog';
import { runDeterministicPreflight } from './deterministicRules';
import { InspectionProfileError, parseInspectionProfileJson } from './inspectionProfile';
import { extractPdfNativeText, type PdfJsModule } from './pdfTextExtraction';
import { nativeTextNeedsOcr } from './localOcrClient';
import type { ExtractedPdfText } from './preflightTypes';
import {
  isTrustedLocalBackendUrl,
  resolveAiReviewApiBaseUrl,
  resolveLocalBackendUploadBaseUrl,
  resolvePdfApiBaseUrl,
} from '../pdf/pdfProcessingClient';
import type { PreflightReviewPackage } from './reviewPackage/reviewPackageTypes';

assert.equal(resolvePdfApiBaseUrl({ protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:3001' }), 'http://127.0.0.1:3001');
assert.equal(resolvePdfApiBaseUrl({ protocol: 'http:', hostname: 'localhost', origin: 'http://localhost:3000' }), 'http://localhost:8080');
assert.equal(resolvePdfApiBaseUrl({ protocol: 'file:', hostname: '', origin: 'null' }), 'http://localhost:8080');
assert.equal(resolvePdfApiBaseUrl({ protocol: 'http:', hostname: '100.100.50.25', origin: 'http://100.100.50.25:3000' }), 'http://100.100.50.25:3000');
assert.equal(resolvePdfApiBaseUrl({ protocol: 'http:', hostname: 'koohawn.tail8458b1.ts.net', origin: 'http://koohawn.tail8458b1.ts.net:3000' }), 'http://koohawn.tail8458b1.ts.net:3000');
assert.equal(resolveLocalBackendUploadBaseUrl({ protocol: 'http:', hostname: 'koohawn.tail8458b1.ts.net', origin: 'http://koohawn.tail8458b1.ts.net:3000' }), 'http://koohawn.tail8458b1.ts.net:8080');
assert.equal(resolveLocalBackendUploadBaseUrl({ protocol: 'http:', hostname: '100.100.50.25', origin: 'http://100.100.50.25:3000' }), 'http://100.100.50.25:8080');
assert.equal(resolveLocalBackendUploadBaseUrl({ protocol: 'https:', hostname: 'koohawn.tail8458b1.ts.net', origin: 'https://koohawn.tail8458b1.ts.net:3000' }), 'https://koohawn.tail8458b1.ts.net:3000');
assert.equal(resolveAiReviewApiBaseUrl({ protocol: 'http:', hostname: 'koohawn.tail8458b1.ts.net', origin: 'http://koohawn.tail8458b1.ts.net:3000' }), 'http://koohawn.tail8458b1.ts.net:8080');
assert.equal(resolveAiReviewApiBaseUrl({ protocol: 'http:', hostname: '100.100.50.25', origin: 'http://100.100.50.25:3000' }), 'http://100.100.50.25:8080');
assert.equal(resolveAiReviewApiBaseUrl({ protocol: 'https:', hostname: 'koohawn.tail8458b1.ts.net', origin: 'https://koohawn.tail8458b1.ts.net:3000' }), 'https://koohawn.tail8458b1.ts.net:3000');
assert.equal(resolveAiReviewApiBaseUrl({ protocol: 'http:', hostname: 'example.com', origin: 'http://example.com:3000' }), 'http://example.com:3000');
assert.equal(isTrustedLocalBackendUrl('http://localhost:8080'), true);
assert.equal(isTrustedLocalBackendUrl('http://100.64.0.1:3000'), true);
assert.equal(isTrustedLocalBackendUrl('http://100.127.255.254:3000'), true);
assert.equal(isTrustedLocalBackendUrl('http://100.128.0.1:3000'), false);
assert.equal(isTrustedLocalBackendUrl('http://koohawn.tail8458b1.ts.net:3000'), true);
assert.equal(isTrustedLocalBackendUrl('http://[fd7a:115c:a1e0::1234]:3000'), true);
assert.equal(isTrustedLocalBackendUrl('http://192.168.0.10:3000'), false);
assert.equal(isTrustedLocalBackendUrl('https://example.com'), false);

const profileJson = JSON.stringify({
  schemaVersion: 1,
  id: 'profile_leaflet_kr',
  name: '한국어 제품 리플릿',
  rules: [
    { id: 'rule_required_warning', label: '필수 경고문', type: 'requiredText', expected: '사용 전 확인', severity: 'high' },
    { id: 'rule_model', label: '모델명', type: 'exactValue', expected: 'LE-0210500', severity: 'critical' },
    { id: 'rule_price', label: '가격', type: 'number', expected: '19,500원', severity: 'critical' },
    { id: 'rule_old_model', label: '이전 모델명', type: 'forbiddenText', expected: 'LE-0210100', severity: 'critical' },
    { id: 'rule_consistency', label: '모델명 일관성', type: 'consistency', expected: 'LE-0210500', severity: 'high', pageScope: [1, 2] },
    { id: 'rule_spelling', label: '맞춤법과 띄어쓰기', type: 'spellingSpacing', ignoredTerms: ['GANI'], severity: 'low' },
  ],
});

const profile = parseInspectionProfileJson(profileJson);
assert.equal(profile.rules.length, 6);
assert.throws(
  () => parseInspectionProfileJson(JSON.stringify({
    schemaVersion: 1, id: 'profile_bad', name: 'bad', rules: [
      { id: 'rule_bad', label: '값', type: 'number', severity: 'high', invented: true },
    ],
  })),
  (error: unknown) => error instanceof InspectionProfileError && error.code === 'preflight.profile_invalid',
);

const pdfjs: PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async page => ({
        getTextContent: async () => ({
          items: page === 1
            ? [{ str: 'LE-0210500' }, { str: '가격 19,500원', hasEOL: true }, { str: '사용 전 확인' }]
            : [],
        }),
      }),
      destroy: async () => undefined,
    }),
  }),
};

const extracted = await extractPdfNativeText(new Blob(['%PDF-local-only']), { pdfjs });
assert.equal(extracted.pageCount, 2);
assert.match(extracted.pages[0].text, /19,500원/);
assert.equal(extracted.pages[1].normalizedText, '');
assert.equal(extracted.pages[0].evidence.id, (await extractPdfNativeText(new Blob(['different']), { pdfjs })).pages[0].evidence.id);
assert.equal(nativeTextNeedsOcr('LE10210600(C004) 645x35x455MM 제조년월 2026-08', 24), false);
assert.equal(nativeTextNeedsOcr('ÃÂâ���@@@###%%%___broken_font_map_0001', 24), true);
assert.equal(nativeTextNeedsOcr('짧음', 24), true);

const findings = runDeterministicPreflight(profile, extracted);
const byRule = new Map(findings.filter(finding => finding.ruleId).map(finding => [finding.ruleId, finding]));
assert.equal(byRule.get('rule_required_warning')?.status, 'pass');
assert.equal(byRule.get('rule_model')?.status, 'pass');
assert.equal(byRule.get('rule_price')?.status, 'pass');
assert.equal(byRule.get('rule_old_model')?.status, 'pass');
assert.equal(byRule.get('rule_consistency')?.status, 'review', '빈 대상 페이지는 consistency fail로 확정하면 안 됩니다.');
assert.equal(byRule.get('rule_spelling')?.status, 'pass', '기본 패턴 검사 자체는 완료로 표시하고 의심 표현만 별도 review로 추가해야 합니다.');
assert.ok(findings.some(finding => !finding.ruleId && finding.page === 2 && finding.status === 'review'));

const typoExtracted: ExtractedPdfText = {
  pageCount: 1,
  pages: [{
    page: 1,
    text: '이 기능은 사용할수 있고 안되요 표기는 수정해야 합니다.',
    normalizedText: '이 기능은 사용할수 있고 안되요 표기는 수정해야 합니다.',
    evidence: {
      id: 'evidence_typo_page_1', kind: 'native-text', page: 1,
      text: '이 기능은 사용할수 있고 안되요 표기는 수정해야 합니다.',
      normalizedText: '이 기능은 사용할수 있고 안되요 표기는 수정해야 합니다.', confidence: 1, sourceDiffIds: [],
    },
  }],
};
const localLanguage = runBasicLanguageChecks(createDefaultInspectionProfile(), typoExtracted);
assert.ok(localLanguage.some(item => item.foundText === '할수' && item.expectedText === '할 수'));
assert.ok(localLanguage.some(item => item.foundText === '안되요' && item.expectedText === '안 돼요'));

const sourceBlob = new Blob(['%PDF-source-must-not-be-uploaded'], { type: 'application/pdf' });
const source: WorkflowArtifact = {
  id: 'source_pdf', kind: 'file', name: 'leaflet.pdf', mimeType: 'application/pdf',
  size: sourceBlob.size, blob: sourceBlob, metadata: {}, createdAt: 1,
};
const mockReviewPackage = async (_source: Blob, packageExtracted: ExtractedPdfText): Promise<PreflightReviewPackage> => ({
  manifest: {
    schemaVersion: 1,
    packageId: 'review_package_fixture',
    originalFileName: 'leaflet.pdf',
    originalSha256: 'a'.repeat(64),
    packageSha256: 'b'.repeat(64),
    pageCount: packageExtracted.pageCount,
    originalBytes: sourceBlob.size,
    packagedPdfBytes: 12,
    textEvidenceBytes: 12,
    combinedBytes: 24,
    renderDpi: 220,
    jpegQuality: 0.8,
    preset: 'small-text',
    promptVersion: 3,
    resultSchemaVersion: 1,
    createdAt: '2026-08-17T00:00:00.000Z',
  },
  reviewPdf: new Blob(['%PDF-package'], { type: 'application/pdf' }),
  textEvidence: new Blob([JSON.stringify({ pages: packageExtracted.pages })], { type: 'application/json' }),
  extractedText: packageExtracted,
  pageImages: packageExtracted.pages.map(page => ({
    page: page.page,
    name: `page-${String(page.page).padStart(4, '0')}.jpg`,
    mimeType: 'image/jpeg',
    width: 100,
    height: 100,
    blob: new Blob([`page-${page.page}`], { type: 'image/jpeg' }),
  })),
});
const progress: string[] = [];
const context: ExecutorContext = {
  signal: new AbortController().signal,
  artifacts: { get: () => undefined, add: () => undefined },
  environment: 'web',
  reportProgress: value => progress.push(value.message ?? ''),
};
let requestBody = '';
const aiExecutor = createPrintPreflightExecutor({
  pdfjs,
  now: () => 10,
  createId: () => 'report_ai',
  baseUrl: 'https://review.invalid',
  buildReviewPackage: mockReviewPackage,
  fetch: async (_url, init) => {
    const form = init?.body as FormData;
    requestBody = String(form.get('request') ?? '');
    const request = JSON.parse(requestBody);
    assert.equal(await (form.get('reviewPdf') as Blob).text(), '%PDF-package');
    return Response.json({
      status: 'completed',
      provider: 'mock',
      model: 'mock-v1',
      review: {
        schemaVersion: 1,
        findings: [{
          id: 'finding_ai_spelling', ruleId: 'rule_spelling', source: 'ai', status: 'fail', severity: 'low', page: 1,
          evidenceIds: [request.bundle.evidence[0].id], description: '띄어쓰기 의심', suggestedFix: '제안만 표시', confidence: 0.8,
        }],
      },
    });
  },
});
const aiResult = await aiExecutor({ artifacts: [source], parameters: { profileJson, aiReviewEnabled: true } }, context);
const aiReport = JSON.parse(await aiResult.artifacts[0].blob!.text());
assert.equal(aiReport.aiReviewStatus, 'completed');
assert.equal(aiReport.reviewMode, 'ai');
assert.equal(aiReport.aiProvider, 'mock');
assert.equal(aiReport.aiModel, 'mock-v1');
assert.ok(aiReport.findings.every((finding: { source: string }) => finding.source === 'ai'), 'AI 모드 결과에는 AI 항목만 표시해야 합니다.');
assert.ok(aiReport.localFindings.every((finding: { source: string }) => finding.source === 'rule-engine'), '로컬 결과는 별도 보조 기록으로 보존해야 합니다.');
assert.equal(aiReport.findings.find((finding: { id: string }) => finding.id === 'finding_ai_spelling').status, 'review');
assert.equal(requestBody.includes('%PDF-source-must-not-be-uploaded'), false, '원본 PDF 전체를 AI endpoint에 전송하면 안 됩니다.');
assert.equal(requestBody.includes('profile_leaflet_kr'), true);
assert.equal(requestBody.includes('gpt-primary-whole-document-review'), true);

let wholeDocumentCalls = 0;
let localCandidatesExcluded = false;
let referenceContextPreserved = false;
const pageBatchExtracted: ExtractedPdfText = {
  pageCount: 2,
  pages: [
    typoExtracted.pages[0],
    {
      page: 2, text: '두번째 페이지 입니다', normalizedText: '두번째 페이지 입니다',
      evidence: { id: 'evidence_page_batch_2', kind: 'native-text', page: 2, text: '두번째 페이지 입니다', normalizedText: '두번째 페이지 입니다', confidence: 1, sourceDiffIds: [] },
    },
  ],
};
const pageBatchExecutor = createPrintPreflightExecutor({
  extractText: async () => pageBatchExtracted,
  buildReviewPackage: mockReviewPackage,
  fetch: async (_url, init) => {
    wholeDocumentCalls += 1;
    const form = init?.body as FormData;
    const request = JSON.parse(String(form.get('request')));
    assert.equal(request.bundle.evidence.length, 2, '전체 문서의 모든 페이지 evidence를 한 요청에 포함해야 합니다.');
    assert.equal(form.getAll('pageImages').length, 2, 'Codex Bridge에는 로컬 렌더 페이지를 순서대로 첨부해야 합니다.');
    localCandidatesExcluded = Array.isArray(request.policy?.localCandidates) && request.policy.localCandidates.length === 0;
    referenceContextPreserved = Array.isArray(request.policy?.referenceContext)
      && request.policy.referenceContext.length === 1
      && request.policy.referenceContext[0]?.label === 'PPS 지원'
      && request.policy.referenceContext[0]?.value === '3.3V-11V/5A';
    return Response.json({
      status: 'completed', provider: 'mock', model: 'mock-vlm',
      review: { schemaVersion: 1, findings: request.bundle.evidence.map((evidence: { id: string; page: number }) => ({
        id: `finding_page_${evidence.page}`, source: 'ai', status: 'review', severity: 'low', page: evidence.page,
        evidenceIds: [evidence.id], description: `${evidence.page}페이지 검토`, confidence: 0.8,
      })) },
    });
  },
});
await pageBatchExecutor({
  artifacts: [source],
  parameters: {
    aiReviewEnabled: true,
    aiReviewProvider: 'codex_bridge',
    referenceContext: JSON.stringify([{ label: 'PPS 지원', value: '3.3V-11V/5A', sourceLabel: '가이드 · 3슬라이드' }]),
  },
}, context);
assert.equal(wholeDocumentCalls, 1, 'AI 검수는 전체 문서를 한 요청으로 검토해야 합니다.');
assert.equal(localCandidatesExcluded, true, 'AI 전체 검수는 로컬 후보 목록에 제한되면 안 됩니다.');
assert.equal(referenceContextPreserved, true, '사람이 승인한 참고 정보는 AI 전체 문서 검수의 비필수 context로 전달해야 합니다.');

const failedAi = createPrintPreflightExecutor({
  pdfjs,
  createId: () => 'report_failed_ai',
  buildReviewPackage: mockReviewPackage,
  fetch: async () => Response.json({ error: { code: 'ai_review.not_configured' } }, { status: 503 }),
});
const failedResult = await failedAi({ artifacts: [source], parameters: { profileJson, aiReviewEnabled: true } }, context);
const failedReport = JSON.parse(await failedResult.artifacts[0].blob!.text());
assert.equal(failedReport.aiReviewStatus, 'failed');
assert.deepEqual(failedReport.findings, [], 'AI 실패를 로컬 결과 성공처럼 표시하면 안 됩니다.');
assert.deepEqual(failedReport.localFindings, aiReport.localFindings, 'AI 실패 시 로컬 결과는 별도 보조 기록으로 유지해야 합니다.');

const extractionFailure = createPrintPreflightExecutor({
  createId: () => 'report_extraction_failed',
  extractText: async () => { throw new Error('broken pdf'); },
});
const extractionResult = await extractionFailure({
  artifacts: [source], parameters: { profileJson, aiReviewEnabled: false },
}, context);
const extractionReport = JSON.parse(await extractionResult.artifacts[0].blob!.text());
assert.equal(extractionReport.aiReviewStatus, 'skipped');
assert.ok(extractionReport.findings.some((finding: { status: string; description: string }) => (
  finding.status === 'review' && finding.description.includes('텍스트 추출에 실패')
)));

const capability = getCapability('print.preflight.review')!;
assert.equal(capability.executionMode, 'hybrid');
assert.equal(capability.requiresHandoff?.({ artifacts: [source], parameters: {} }), false);
assert.equal(capability.requiresHandoff?.({ artifacts: [source], parameters: { profileJson } }), false);
assert.ok(createDefaultExecutorCatalog().get('print.preflight.review'));
assert.ok(progress.includes('AI 전체 문서 검수 결과 확인 완료'));

const baselineExecutor = createPrintPreflightExecutor({
  extractText: async () => typoExtracted,
  createId: () => 'report_baseline',
});
const baselineResult = await baselineExecutor({ artifacts: [source], parameters: { aiReviewEnabled: false } }, context);
const baselineReport = JSON.parse(await baselineResult.artifacts[0].blob!.text());
assert.equal(baselineReport.profileId, 'profile_basic_document_review');
assert.ok(baselineReport.findings.some((item: { foundText?: string }) => item.foundText === '안되요'));
assert.ok(baselineReport.findings.some((item: { foundText?: string; expectedText?: string }) => item.foundText === '할수' && item.expectedText === '할 수'));

const ocrEvidence = {
  ...extracted.pages[0].evidence,
  id: 'evidence_ocr_page_1',
  kind: 'ocr-text' as const,
  confidence: 0.86,
};
const ocrTarget: ExtractedPdfText = {
  pageCount: 1,
  pages: [{ ...extracted.pages[0], evidence: ocrEvidence }],
};
const guardedOcrFindings = applyOcrConfidencePolicy([
  {
    id: 'finding_missing_ocr', source: 'rule-engine', status: 'fail', severity: 'high', page: 1,
    ruleLabel: '제품명', evidenceIds: [ocrEvidence.id], description: '값을 찾지 못함', confidence: 1,
  },
  {
    id: 'finding_explicit_ocr_mismatch', source: 'rule-engine', status: 'fail', severity: 'high', page: 1,
    ruleLabel: '내부박스 MEAS', evidenceIds: [ocrEvidence.id], foundText: '645 × 35 × 455mm',
    expectedText: '665 × 255 × 480mm', description: '값 불일치', confidence: 1,
  },
], ocrTarget);
assert.equal(guardedOcrFindings[0].status, 'review', 'OCR가 못 찾은 값은 실제 오류로 확정하면 안 됩니다.');
assert.equal(guardedOcrFindings[1].status, 'fail', 'OCR가 명시적으로 읽은 고신뢰도 값 불일치는 유지해야 합니다.');

console.log('preflight.verify: strict profile, native text, deterministic rules, AI fallback, artifact and handoff ok');
