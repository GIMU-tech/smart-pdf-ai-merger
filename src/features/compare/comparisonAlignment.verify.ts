import assert from 'node:assert/strict';
import type { ExtractedPdfText } from '../preflight/preflightTypes';
import { computeTranslationAlignment } from './comparisonAlignment';
import { createComparisonEvidence } from './comparisonReviewPackage';
import { detectVisualDiffRegionsFromRgba, estimateProjectionTranslation } from './comparisonPageRenderer';

function extracted(offsetX = 0, offsetY = 0): ExtractedPdfText {
  const labels = [
    { text: 'MODEL C004', x: 0.12, y: 0.18 },
    { text: '645 x 35 x 455mm', x: 0.44, y: 0.42 },
    { text: 'TEL. 1833-7558', x: 0.67, y: 0.71 },
  ];
  return {
    pageCount: 1,
    pages: [{
      page: 1,
      text: labels.map(item => item.text).join('\n'),
      normalizedText: labels.map(item => item.text).join(' '),
      evidence: {
        id: `page_${offsetX}_${offsetY}`,
        kind: 'native-text',
        page: 1,
        text: labels.map(item => item.text).join('\n'),
        normalizedText: labels.map(item => item.text).join(' '),
        confidence: 1,
        sourceDiffIds: [],
        regions: labels.map((item, index) => ({
          id: `region_${index}_${offsetX}_${offsetY}`,
          text: item.text,
          normalizedText: item.text,
          confidence: 1,
          dpi: 72,
          bbox: { x: item.x + offsetX, y: item.y + offsetY, width: 0.12, height: 0.025 },
        })),
      },
    }],
    ocr: { status: 'not-needed', pages: [], warnings: [] },
  };
}

const before = extracted(0, 0);
const afterShifted = extracted(0.0142, -0.006);
const sameBox = { width: 1000, height: 700 };
const alignment = computeTranslationAlignment(1, before.pages[0], afterShifted.pages[0], sameBox, sameBox);
assert.equal(alignment.applied, true);
assert.equal(alignment.reason, 'translation-detected');
assert.ok(Math.abs(alignment.offsetX + 0.0142) < 0.00001);
assert.ok(Math.abs(alignment.offsetY - 0.006) < 0.00001);
assert.equal(alignment.inlierAnchors, 3);
assert.ok(alignment.confidence >= 0.9);

const changedSize = computeTranslationAlignment(
  1,
  before.pages[0],
  afterShifted.pages[0],
  sameBox,
  { width: 1000, height: 720 },
);
assert.equal(changedSize.applied, false);
assert.equal(changedSize.reason, 'page-size-changed');

const evidence = createComparisonEvidence(before, afterShifted, [sameBox], [sameBox]);
assert.equal(evidence.pages[0].alignment.applied, true);
const afterBlock = evidence.pages[0].after?.blocks[0];
assert.ok(afterBlock);
assert.ok(Math.abs((afterBlock?.alignedBbox.x || 0) - (before.pages[0].evidence.regions?.[0].bbox.x || 0)) < 0.00001);
assert.ok(Math.abs((afterBlock?.alignedBbox.y || 0) - (before.pages[0].evidence.regions?.[0].bbox.y || 0)) < 0.00001);

const projection = [0, 0, 2, 8, 10, 4, 0, 0, 0, 0];
const shiftedProjection = [0, 0, 0, 0, 2, 8, 10, 4, 0, 0];
const projectedAlignment = estimateProjectionTranslation(projection, shiftedProjection, 0.4);
assert.equal(projectedAlignment.shift, -2);
assert.ok(projectedAlignment.score > projectedAlignment.zeroScore);

const width = 120;
const height = 80;
const beforePixels = new Uint8ClampedArray(width * height * 4).fill(255);
const afterPixels = new Uint8ClampedArray(beforePixels);
for (let y = 28; y < 39; y += 1) {
  for (let x = 42; x < 58; x += 1) {
    const offset = (y * width + x) * 4;
    afterPixels[offset] = 20;
    afterPixels[offset + 1] = 20;
    afterPixels[offset + 2] = 20;
  }
}
const visualChange = detectVisualDiffRegionsFromRgba({ width, height, before: beforePixels, after: afterPixels, page: 1 });
assert.equal(visualChange.reliable, true);
assert.ok(visualChange.regions.length >= 1);
assert.ok(visualChange.regions[0].bbox.x < 0.5 && visualChange.regions[0].bbox.x + visualChange.regions[0].bbox.width > 0.35);

const onePixelNoise = new Uint8ClampedArray(beforePixels);
onePixelNoise[0] = 220;
const visualNoise = detectVisualDiffRegionsFromRgba({ width, height, before: beforePixels, after: onePixelNoise, page: 1 });
assert.equal(visualNoise.regions.length, 0);

console.log('comparisonAlignment.verify: text-anchor translation, image-projection fallback math, filtered visual diff, size-change guard, and aligned evidence coordinates ok');
