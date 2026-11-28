import assert from 'node:assert/strict';
import type { ExtractedPdfText } from '../preflight/preflightTypes';
import {
  collectComparisonDetailRegions,
  createComparisonEvidence,
  createComparisonModelRouting,
  printComparisonNativeTextNeedsOcr,
} from './comparisonReviewPackage';

function extracted(text: string): ExtractedPdfText {
  return {
    pageCount: 1,
    pages: [{
      page: 1,
      text,
      normalizedText: text,
      evidence: {
        id: `evidence_${text}`,
        kind: 'native-text',
        page: 1,
        text,
        normalizedText: text,
        confidence: 1,
        sourceDiffIds: [],
        regions: [{
          id: `region_${text}`,
          text,
          normalizedText: text,
          confidence: 1,
          dpi: 72,
          bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.05 },
        }],
      },
    }],
    ocr: { status: 'not-needed', pages: [], warnings: [] },
  };
}

const evidence = createComparisonEvidence(
  extracted('정격출력 70W'),
  extracted('정격출력 65W'),
  [{ width: 600, height: 400 }],
  [{ width: 612, height: 400 }],
  [{
    page: 1,
    pageSummary: '숫자 변경',
    normalization: {
      offsetX: 18,
      offsetY: 4,
      scaleX: 1,
      scaleY: 1,
      effectiveDPI: 144,
      requestedDPI: 150,
    },
    diffs: [{
      type: 'number_changed',
      severity: 'critical',
      desc: '정격 출력 변경',
      bbox: { x: 120, y: 80, width: 60, height: 20 },
      textInfo: { beforeStr: '70W', afterStr: '65W' },
    }],
  }],
);

assert.equal(evidence.pages.length, 1);
assert.equal(evidence.pages[0].geometry.widthDeltaPt, 12);
assert.equal(evidence.pages[0].geometry.heightDeltaPt, 0);
assert.equal(evidence.pages[0].normalization?.offsetX, 18);
assert.equal(evidence.pages[0].localHints.length, 1);
assert.equal(evidence.pages[0].localHints[0].type, 'number_changed');
assert.equal(evidence.pages[0].localHints[0].beforeText, '70W');
assert.equal(evidence.pages[0].localHints[0].afterText, '65W');
assert.ok(evidence.pages[0].localHints[0].bboxNormalized);
assert.ok((evidence.pages[0].localHints[0].bboxNormalized?.x || 0) > 0);
assert.ok(evidence.evidenceIds.includes(evidence.pages[0].evidenceId));
assert.ok(evidence.evidenceIds.includes(evidence.pages[0].localHints[0].evidenceId));
assert.equal(evidence.localHintCount, 1);

const alignedEvidence = createComparisonEvidence(
  extracted('동일한 기준 문구'),
  extracted('동일한 기준 문구'),
  [{ width: 600, height: 400 }],
  [{ width: 600, height: 400 }],
  [],
  [{
    page: 1,
    applied: true,
    offsetX: 0.01,
    offsetY: -0.02,
    matchedAnchors: 3,
    inlierAnchors: 3,
    confidence: 0.92,
    method: 'text-anchors',
    reason: 'translation-detected',
  }],
);
const transmittedEvidenceIds = new Set(alignedEvidence.pages.flatMap(page => [
  page.evidenceId,
  ...page.localHints.map(hint => hint.evidenceId),
  ...(page.before?.blocks || []).map(block => block.evidenceId),
  ...(page.after?.blocks || []).map(block => block.evidenceId),
]));
assert.equal(alignedEvidence.pages[0].alignment.applied, true);
assert.deepEqual(alignedEvidence.evidenceIds.filter(id => !transmittedEvidenceIds.has(id)), []);
assert.equal(alignedEvidence.evidenceIds.some(id => id.startsWith('alignment_')), false);

const detailRegions = collectComparisonDetailRegions(
  extracted('LE10210600(C004) 645x35x455MM'),
  extracted('LE10210612(C004) 645x40x455MM'),
  [{ width: 1000, height: 700 }],
  [{ width: 1000, height: 700 }],
  [],
);
assert.ok(detailRegions.length >= 1);
assert.equal(detailRegions[0].page, 1);
assert.ok(detailRegions[0].bbox.width >= 0.12);
assert.ok(detailRegions[0].bbox.height >= 0.08);

const copyOnlyMismatchRegions = collectComparisonDetailRegions(
  extracted('PLATE FOR FOLDABLEMODULAR SHELVING'),
  extracted('PLATE FOR FOLDABLE MODULAR SHELVING'),
  [{ width: 1000, height: 700 }],
  [{ width: 1000, height: 700 }],
  [],
);
assert.equal(copyOnlyMismatchRegions.length, 1, '숫자가 없는 문구/띄어쓰기 변경도 고해상도 상세 비교 후보로 유지해야 합니다.');
assert.match(copyOnlyMismatchRegions[0].label, /문자 불일치 후보/);

assert.equal(
  printComparisonNativeTextNeedsOcr('Premium storage shelf for home use', 'Premium storage shelf for office use'),
  false,
  '정상 Native Text가 서로 달라도 OCR을 다시 돌리면 안 됩니다.',
);
assert.equal(
  printComparisonNativeTextNeedsOcr('70W', '65W'),
  false,
  '짧지만 정상인 Native Text 숫자 변경도 OCR 없이 비교해야 합니다.',
);
assert.equal(printComparisonNativeTextNeedsOcr('', '65W'), true, '한쪽 Native Text가 없으면 OCR이 필요합니다.');
assert.equal(
  printComparisonNativeTextNeedsOcr('ÃÂâð����', '정상 문구'),
  true,
  '깨진 Native Text는 OCR로 보완해야 합니다.',
);

const stableAlignment = [{
  page: 1,
  applied: false,
  offsetX: 0,
  offsetY: 0,
  matchedAnchors: 3,
  inlierAnchors: 3,
  confidence: 1,
  method: 'text-anchors' as const,
  reason: 'no-translation' as const,
}];

const lunaRouting = createComparisonModelRouting(
  extracted('PLATE FOR FOLDABLEMODULAR SHELVING'),
  extracted('PLATE FOR FOLDABLE MODULAR SHELVING'),
  copyOnlyMismatchRegions,
  stableAlignment,
);
assert.equal(lunaRouting.initialModel, 'gpt-5.6-luna', '정상 텍스트 레이어의 일반 문구 변경은 LUNA high로 시작해야 합니다.');
assert.deepEqual(lunaRouting.reasons, []);
assert.equal(lunaRouting.mustExplainRegions.length, 1);

const localizedVisualRouting = createComparisonModelRouting(
  extracted('Finish option: Soft gray surface'),
  extracted('Finish option: Warm beige surface'),
  [{
    id: 'detail_visual_clean_copy',
    page: 1,
    label: '픽셀 변화 후보: 시각 변화 후보 · 0.264% changed',
    bbox: { x: 0.16, y: 0.24, width: 0.36, height: 0.264 },
  }],
  stableAlignment,
);
assert.equal(localizedVisualRouting.initialModel, 'gpt-5.6-luna');
assert.deepEqual(localizedVisualRouting.reasons, []);
assert.equal(localizedVisualRouting.mustExplainRegions.length, 1, '확장 Crop이 약 10%여도 실제 국소 visual diff는 LUNA 누락 감시 후보로 유지해야 합니다.');

const broadVisualRouting = createComparisonModelRouting(
  extracted('동일한 문구'),
  extracted('동일한 문구'),
  [{
    id: 'detail_visual_broad_artwork',
    page: 1,
    label: '픽셀 변화 후보: 넓은 대지 변화',
    bbox: { x: 0.1, y: 0.1, width: 0.55, height: 0.4 },
  }],
  stableAlignment,
);
assert.equal(broadVisualRouting.mustExplainRegions.length, 0, '넓은 대지/아트워크 변화는 LUNA→SOL 강제 승격 후보에서 제외해야 합니다.');

const protectedRouting = createComparisonModelRouting(
  extracted('LE10210600(C004) 645x35x455MM'),
  extracted('LE10210612(C004) 645x40x455MM'),
  detailRegions,
  stableAlignment,
);
assert.equal(protectedRouting.initialModel, 'gpt-5.6-sol', '품번/치수 변경은 SOL high로 바로 승격해야 합니다.');
assert.ok(protectedRouting.reasons.includes('protected-text-change'));

const ocrExtracted: ExtractedPdfText = {
  ...extracted('일반 문구'),
  ocr: {
    status: 'completed',
    engine: 'test-ocr',
    languages: ['kor', 'eng'],
    pages: [1],
    averageConfidence: 0.9,
    warnings: [],
  },
};
const ocrRouting = createComparisonModelRouting(
  ocrExtracted,
  extracted('일반 문구 수정'),
  copyOnlyMismatchRegions,
  stableAlignment,
);
assert.equal(ocrRouting.initialModel, 'gpt-5.6-sol', 'OCR을 실제 사용한 문서는 SOL high로 시작해야 합니다.');
assert.ok(ocrRouting.reasons.includes('ocr-used'));

console.log('comparisonReviewPackage.verify: geometry, detail selection, alignment evidence and LUNA/SOL routing verified');
