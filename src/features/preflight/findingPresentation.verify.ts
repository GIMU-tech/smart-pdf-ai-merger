import assert from 'node:assert/strict';
import {
  getWritingCorrectionLabel,
  isInlineTextCorrectionFinding,
  tightenInlineTextCorrectionRegion,
} from './findingPresentation';
import type { PreflightFinding } from './preflightTypes';

function finding(overrides: Partial<PreflightFinding>): PreflightFinding {
  return {
    id: 'finding_test',
    source: 'ai',
    status: 'review',
    severity: 'medium',
    page: 1,
    evidenceIds: [],
    description: '맞춤법·띄어쓰기·오타 확인',
    confidence: 0.9,
    ...overrides,
  };
}

assert.equal(getWritingCorrectionLabel(finding({
  foundText: '600 전용상판',
  expectedText: '600 전용 상판',
  ruleLabel: '띄어쓰기 오류',
})), '띄어쓰기 수정');

assert.equal(getWritingCorrectionLabel(finding({
  foundText: 'FOLDABLEMODULAR',
  expectedText: 'FOLDABLE MODULAR',
  ruleLabel: '영어 단어 사이 공백 누락',
})), '띄어쓰기 수정');

assert.equal(getWritingCorrectionLabel(finding({
  foundText: 'MADE IN CHNA',
  expectedText: 'MADE IN CHINA',
  ruleLabel: '영문 오타',
})), '맞춤법 수정');

assert.equal(getWritingCorrectionLabel(finding({
  foundText: '19,000원',
  expectedText: '19,500원',
  ruleLabel: '가격 확인',
  description: '기준 가격과 대조',
})), null);

assert.equal(isInlineTextCorrectionFinding(finding({
  foundText: '貼紙의颜色',
  expectedText: '貼紙の顔色',
  description: '현재 문구와 제안 문구가 다릅니다.',
})), true, '규칙에 묶이지 않은 AI 문구 교정은 밑줄 표시 대상이어야 합니다.');

assert.equal(isInlineTextCorrectionFinding(finding({
  foundText: '19,000원',
  expectedText: '19,500원',
  ruleId: 'rule_price',
  ruleLabel: '가격 확인',
  description: '기준 가격과 대조',
})), false, '값 전체 비교는 기존 박스 표시를 유지해야 합니다.');

const sentenceRegion = {
  id: 'region_sentence',
  text: '请按照样品貼紙의顏色（银色）印刷质量标签。',
  normalizedText: '请按照样品貼紙의顏色(银色)印刷质量标签。',
  confidence: 1,
  dpi: 72,
  bbox: { x: 0.5, y: 0.1, width: 0.4, height: 0.05 },
};
const tightened = tightenInlineTextCorrectionRegion(finding({
  foundText: '貼紙의顏色',
  expectedText: '貼紙の顔色',
  description: '현재 문구와 제안 문구가 다릅니다.',
}), sentenceRegion);
assert.ok(tightened.bbox.x > sentenceRegion.bbox.x);
assert.ok(tightened.bbox.width < sentenceRegion.bbox.width * 0.4, '문장 일부 교정 밑줄은 문장 전체 폭을 사용하면 안 됩니다.');

const tableRegion = {
  ...sentenceRegion,
  id: 'region_table_row',
  text: 'MEAS 665 ×255×480(mm) N.W kg G.W kg',
  normalizedText: 'MEAS 665 ×255×480(mm) N.W kg G.W kg',
  bbox: { x: 0.1, y: 0.2, width: 0.75, height: 0.04 },
  fragments: [
    { text: 'MEAS', bbox: { x: 0.1, y: 0.2, width: 0.08, height: 0.04 } },
    { text: '665 ×255×480(mm)', bbox: { x: 0.1, y: 0.24, width: 0.27, height: 0.04 } },
    { text: 'N.W', bbox: { x: 0.48, y: 0.2, width: 0.06, height: 0.04 } },
    { text: 'kg', bbox: { x: 0.59, y: 0.24, width: 0.04, height: 0.04 } },
    { text: 'G.W', bbox: { x: 0.66, y: 0.2, width: 0.06, height: 0.04 } },
  ],
};
const tableTightened = tightenInlineTextCorrectionRegion(finding({
  foundText: '665 ×255×480(mm)',
  expectedText: '665 × 255 × 480(mm)',
  ruleLabel: '치수 띄어쓰기 오류',
}), tableRegion);
assert.deepEqual(
  tableTightened.bbox,
  tableRegion.fragments[1].bbox,
  '표 행 전체가 아니라 일치하는 PDF 텍스트 조각 좌표를 사용해야 합니다.',
);

const wholeValue = tightenInlineTextCorrectionRegion(finding({
  foundText: '19,000원',
  expectedText: '19,500원',
  ruleId: 'rule_price',
  ruleLabel: '가격 확인',
  description: '기준 가격과 대조',
}), sentenceRegion);
assert.deepEqual(wholeValue.bbox, sentenceRegion.bbox, '값 전체 비교 박스 좌표는 축소하면 안 됩니다.');

console.log('finding presentation verification passed');
