import assert from 'node:assert/strict';
import { runBasicLanguageChecks } from './basicLanguageChecks';
import { createDefaultInspectionProfile } from './defaultInspectionProfile';
import { extractPdfNativeText, stablePreflightId, type PdfJsModule } from './pdfTextExtraction';
import type { ExtractedPdfText, ReviewEvidence } from './preflightTypes';
import { applyAiPreflightResult, createDeterministicReport } from './resultPolicy';

function item(str: string, x: number, width: number) {
  return { str, width, height: 10, transform: [10, 0, 0, 10, x, 80], fontName: 'MockSans' };
}

const pages = [
  [item('제', 10, 8), item('품', 25, 8), item('문', 40, 8), item('의', 55, 8)],
  [item('제품문', 10, 30), item('의', 55, 8)],
];

const pdfjs: PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: pages.length,
      getPage: async page => ({
        getViewport: () => ({ width: 100, height: 100 }),
        getTextContent: async () => ({ items: pages[page - 1] }),
      }),
    }),
  }),
};

const extracted = await extractPdfNativeText(new Blob(['mock']), { pdfjs });
assert.equal(extracted.pages[0].evidence.regions?.[0]?.text, '제 품 문 의');
assert.equal(extracted.pages[0].evidence.regions?.[0]?.compactText, '제품문의');
assert.equal(extracted.pages[0].evidence.regions?.[0]?.spacingClass, 'uniform-tracking');
assert.equal(extracted.pages[0].evidence.regions?.[0]?.fragments?.length, 4);
assert.ok(
  (extracted.pages[0].evidence.regions?.[0]?.fragments?.[0]?.bbox.width ?? 1) <
    (extracted.pages[0].evidence.regions?.[0]?.bbox.width ?? 0),
  '표시용 텍스트 조각은 합쳐진 줄보다 좁은 실제 PDF 좌표를 보존해야 합니다.',
);
assert.equal(extracted.pages[1].evidence.regions?.[0]?.text, '제품문 의');
assert.equal(extracted.pages[1].evidence.regions?.[0]?.spacingClass, 'irregular');

const eolPdfjs: PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getViewport: () => ({ width: 100, height: 100 }),
        getTextContent: async () => ({
          items: [
            { str: '', width: 0, height: 0, transform: [10, 0, 0, 10, 5, 80], hasEOL: true },
            { str: '큰 제목', width: 30, height: 10, transform: [10, 0, 0, 10, 5, 80] },
            { str: '', width: 0, height: 0, transform: [5, 0, 0, 5, 40, 79], hasEOL: true },
            { str: '첫 안내', width: 20, height: 5, transform: [5, 0, 0, 5, 40, 79] },
            { str: '', width: 0, height: 0, transform: [5, 0, 0, 5, 70, 78], hasEOL: true },
            { str: '문제 문구', width: 20, height: 5, transform: [5, 0, 0, 5, 70, 78] },
          ],
        }),
      }),
    }),
  }),
};
const eolExtracted = await extractPdfNativeText(new Blob(['eol-mock']), { pdfjs: eolPdfjs });
assert.deepEqual(
  eolExtracted.pages[0].evidence.regions?.map(region => region.text),
  ['큰 제목', '첫 안내', '문제 문구'],
  '빈 hasEOL 표식을 버려 서로 다른 문구를 한 영역으로 합치면 안 됩니다.',
);
assert.ok(
  eolExtracted.pages[0].evidence.regions?.every(region => region.bbox.width <= 0.3),
  '분리된 문구 영역은 실제 텍스트 폭을 유지해야 합니다.',
);

const profile = createDefaultInspectionProfile();
const findings = runBasicLanguageChecks(profile, extracted);
assert.equal(findings.some(finding => finding.page === 1 && finding.foundText === '제 품'), false);
assert.equal(findings.some(finding => finding.page === 2 && finding.foundText === '제품문 의'), false,
  '특정 문구를 고정 목록으로 교정하지 않고 명확한 로컬 규칙만 적용해야 합니다.');

const mixedRegionEvidence = evidenceFor(5, '제품문 의 1833-7558 제 품 문 의 1833-7558', 'irregular');
const mixedExtracted: ExtractedPdfText = {
  pageCount: 1,
  pages: [{ page: 5, text: mixedRegionEvidence.text, normalizedText: mixedRegionEvidence.normalizedText, evidence: mixedRegionEvidence }],
};
const mixedFindings = runBasicLanguageChecks(profile, mixedExtracted);
assert.equal(mixedFindings.some(finding => finding.foundText === '제품문 의'), false);
const aiMerged = applyAiPreflightResult(
  createDeterministicReport(profile, mixedFindings, [mixedRegionEvidence]),
  profile,
  { status: 'completed', review: { schemaVersion: 1, findings: [] } },
);
assert.deepEqual(aiMerged.findings, [], 'AI 모드 표시 결과에 로컬 띄어쓰기 후보가 섞이면 안 됩니다.');
assert.deepEqual(aiMerged.localFindings, mixedFindings);

function evidenceFor(page: number, text: string, spacingClass: 'normal' | 'irregular'): ReviewEvidence {
  return {
    id: stablePreflightId('evidence', { page, text }),
    kind: 'native-text',
    page,
    text,
    normalizedText: text,
    confidence: 1,
    sourceDiffIds: [],
    regions: [{
      id: stablePreflightId('region', { page, text }),
      text,
      normalizedText: text,
      compactText: text.replace(/\s+/g, ''),
      spacingClass,
      gapRatios: [1],
      tokenLengths: text.split(/\s+/).map(token => token.length),
      source: 'native-text',
      confidence: 1,
      dpi: 72,
      bbox: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
    }],
  };
}

const acceptedEvidence = evidenceFor(3, '제품 문의', 'normal');
const dependentNounEvidence = evidenceFor(4, '사용할 수', 'irregular');
const normalPhraseEvidence = evidenceFor(9, [
  '및 기능',
  '사용 시',
  '맥세이프 링',
  '중 이상',
  '마그네틱 링',
  '링 거치대',
  '시 제품',
  '폐기 시',
].join(' / '), 'irregular');
const additional: ExtractedPdfText = {
  pageCount: 3,
  pages: [acceptedEvidence, dependentNounEvidence, normalPhraseEvidence].map(evidence => ({
    page: evidence.page,
    text: evidence.text,
    normalizedText: evidence.normalizedText,
    evidence,
  })),
};
const acceptedFindings = runBasicLanguageChecks(profile, additional);
assert.equal(acceptedFindings.some(finding => finding.foundText === '제품 문의'), false);
assert.equal(acceptedFindings.some(finding => finding.foundText === '사용할 수'), false);
for (const phrase of ['및 기능', '사용 시', '맥세이프 링', '중 이상', '마그네틱 링', '링 거치대', '시 제품', '폐기 시']) {
  assert.equal(
    acceptedFindings.some(finding => finding.foundText === phrase),
    false,
    `정상 또는 문맥 의존 표현을 임의로 붙이면 안 됩니다: ${phrase}`,
  );
}

const separatedTableCells = evidenceFor(7, 'kg kg', 'normal');
separatedTableCells.regions![0].gapRatios = [0.35];
const continuousDuplicate = evidenceFor(8, 'NOTICE NOTICE', 'normal');
continuousDuplicate.regions![0].gapRatios = [0.35];
const duplicateFindings = runBasicLanguageChecks(profile, {
  pageCount: 2,
  pages: [separatedTableCells, continuousDuplicate].map(evidence => ({
    page: evidence.page,
    text: evidence.text,
    normalizedText: evidence.normalizedText,
    evidence,
  })),
});
assert.equal(duplicateFindings.some(finding => finding.foundText === 'kg kg'), false);
assert.equal(duplicateFindings.some(finding => finding.foundText === 'NOTICE NOTICE'), true);

const repeatedEvidence = evidenceFor(6, '', 'normal');
const repeatedTexts = [
  '600 전용상판',
  '600 전용 상판',
  '르엘 접이식모듈형 선반 600 전용 상판',
  '르엘 접이식 모듈형 선반 600 전용 상판',
  '1833-7 558',
  '665 ×255×480(mm)',
];
repeatedEvidence.text = repeatedTexts.join('\n');
repeatedEvidence.normalizedText = repeatedTexts.join(' ');
repeatedEvidence.regions = repeatedTexts.map((text, index) => ({
  id: stablePreflightId('region', { page: 6, index, text }),
  text,
  normalizedText: text,
  compactText: text.replace(/\s+/g, ''),
  spacingClass: 'normal',
  gapRatios: [],
  tokenLengths: text.split(/\s+/).map(token => token.length),
  source: 'native-text',
  confidence: 1,
  dpi: 72,
  bbox: { x: 0.1, y: 0.1 + index * 0.1, width: 0.5, height: 0.05 },
}));
const repeatedFindings = runBasicLanguageChecks(profile, {
  pageCount: 1,
  pages: [{ page: 6, text: repeatedEvidence.text, normalizedText: repeatedEvidence.normalizedText, evidence: repeatedEvidence }],
});
assert.ok(repeatedFindings.some(finding => finding.foundText === '600 전용상판' && finding.expectedText === '600 전용 상판'));
assert.ok(repeatedFindings.some(finding => finding.foundText?.includes('접이식모듈형') && finding.expectedText?.includes('접이식 모듈형')));
assert.ok(repeatedFindings.some(finding => finding.foundText === '1833-7 558' && finding.expectedText === '1833-7558'));
assert.ok(repeatedFindings.some(finding => finding.foundText === '665 ×255×480(mm)' && finding.expectedText === '665 × 255 × 480(mm)'));

console.log('layoutSpacing.verify: tracking, repeated variants, phone and dimension spacing verified');
