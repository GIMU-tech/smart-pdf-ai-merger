import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { runDeterministicPreflight } from './deterministicRules';
import { compileLocalInspectionProfile } from './localProfileCompiler';
import { stablePreflightId } from './pdfTextExtraction';
import { extractLocalReferenceSources } from './referenceExtraction';
import type { ExtractedPdfText } from './preflightTypes';

const referenceText = `제품명 : 르엘 접이식 모듈형 선반 600 전용 상판
영문명 : PLATE FOR FOLDABLE MODULAR SHELVING
내부박스 MEAS : 665×255×480mm
외부박스 MEAS : 645×35×455mm
내부박스 QUANTITY : 6
외부박스 QUANTITY : 6
모델명 : C004
수입사(판매처) : (주)르엘코리아
주소 : 서울특별시 도봉구 마들로 13길 61, 창동 씨드큐브 603,604호
제품 문의 : 1833-7558
제조국 : 중국(MADE IN CHINA)
인쇄물 번호 : L005-26-03`;

function extractedPage(page: number, text: string): ExtractedPdfText['pages'][number] {
  const normalizedText = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return {
    page,
    text,
    normalizedText,
    evidence: {
      id: stablePreflightId('evidence', { page, normalizedText }),
      kind: 'native-text',
      page,
      text,
      normalizedText,
      confidence: 1,
      sourceDiffIds: [],
    },
  };
}

const target: ExtractedPdfText = {
  pageCount: 2,
  pages: [
    extractedPage(1, `LE10210600(C004) 内盒 645x35x455MM
르엘 접이식 모듈형 선반 600 전용 상판
PLATE FOR FOLDABLE MODULAR SHELVING Model No. C004
L005-26-03 (주)르엘코리아 서울특별시 도봉구 마들로13길 61, 창동 씨드큐브 603,604호
TEL. 1833-7558 제조국 중국(MADE IN CHINA) MEAS 645 x 35 x 455mm QUANTITY 1PCS`),
    extractedPage(2, `LE10210600(C004) 外箱 665x255x480MM
르엘 접이식 모듈형 선반 600 전용 상판 MEAS 665 × 255 × 480(mm) C004
수입사(판매처) (주)르엘코리아 제품 문의 1833-7558 제조국 중국(MADE IN CHINA)
QUANTITY 6 PCS L005-26-03`),
  ],
};

const compilation = compileLocalInspectionProfile({
  profileId: 'profile_local_sample',
  profileName: '샘플 로컬 검수',
  sections: [{ sourceName: '비교용 정보.txt', location: '전체', text: referenceText }],
  target,
});
assert.equal(compilation.facts.length, 13, '비교 기준 12개와 기본 문서 자체 검사 1개를 함께 제공해야 합니다.');
assert.equal(compilation.warnings.length, 0);
assert.deepEqual(compilation.profile.rules.find(rule => rule.label.includes('내부박스 MEAS'))?.pageScope, [1]);
assert.deepEqual(compilation.profile.rules.find(rule => rule.label.includes('외부박스 MEAS'))?.pageScope, [2]);

const findings = runDeterministicPreflight(compilation.profile, target);
const failures = findings.filter(finding => finding.status === 'fail');
assert.deepEqual(failures.map(finding => finding.ruleId), [
  compilation.profile.rules.find(rule => rule.label === '내부박스 MEAS')?.id,
  compilation.profile.rules.find(rule => rule.label === '외부박스 MEAS')?.id,
  compilation.profile.rules.find(rule => rule.label === '내부박스 QUANTITY')?.id,
]);
assert.equal(findings.filter(finding => finding.status === 'pass').length, 10);
assert.ok(findings
  .filter(finding => finding.ruleId !== 'rule_basic_spelling_spacing')
  .every(finding => finding.sourceLabel === '비교용 정보.txt · 전체'));
assert.equal(findings.find(finding => finding.ruleId === 'rule_basic_spelling_spacing')?.sourceLabel, '기본 문서 자체 검수');
assert.equal(failures.find(finding => finding.ruleLabel === '내부박스 MEAS')?.foundText, '645 × 35 × 455mm');
assert.equal(failures.find(finding => finding.ruleLabel === '외부박스 MEAS')?.foundText, '665 × 255 × 480mm');
assert.equal(failures.find(finding => finding.ruleLabel === '내부박스 QUANTITY')?.foundText, '1');

const pptx = new JSZip();
pptx.file('ppt/slides/slide1.xml', '<p:sld xmlns:a="a" xmlns:p="p"><a:t>모델명: C004</a:t><a:t>가격: 19,500원</a:t></p:sld>');
const pptxFile = new File([await pptx.generateAsync({ type: 'uint8array' })], '기준자료.pptx');
const txtFile = new File(['제품 문의: 1833-7558'], '기준자료.txt', { type: 'text/plain' });
const extracted = await extractLocalReferenceSources({
  directText: '인쇄물 번호: L005-26-03',
  files: [txtFile, pptxFile],
});
assert.equal(extracted.sections.length, 3);
assert.match(extracted.sections.find(section => section.sourceName === '기준자료.pptx')?.text ?? '', /C004.*19,500원/s);
assert.equal(extracted.warnings.length, 0);

console.log('localReference.verify: TXT/PPTX extraction, scoped facts, 10 pass and 3 mismatch ok');
