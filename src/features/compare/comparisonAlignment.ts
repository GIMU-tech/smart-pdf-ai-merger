import type { ExtractedPdfText } from '../preflight/preflightTypes';

export type ComparisonPageBox = { width: number; height: number } | null;

export type ComparisonPageAlignment = {
  page: number;
  applied: boolean;
  offsetX: number;
  offsetY: number;
  matchedAnchors: number;
  inlierAnchors: number;
  confidence: number;
  method: 'text-anchors' | 'image-projection' | 'none';
  reason: 'translation-detected' | 'no-translation' | 'insufficient-anchors' | 'page-size-changed';
};

type TextRegion = NonNullable<ExtractedPdfText['pages'][number]['evidence']['regions']>[number];

type Anchor = {
  key: string;
  x: number;
  y: number;
};

const MIN_ANCHOR_TEXT_LENGTH = 4;
const MAX_TRANSLATION = 0.18;
const INLIER_TOLERANCE = 0.006;
const NO_TRANSLATION_EPSILON = 0.0008;

function normalizeAnchorText(value: string | undefined): string {
  return (value || '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

function usableAnchor(region: TextRegion): Anchor | null {
  const key = normalizeAnchorText(region.normalizedText || region.text);
  if (key.length < MIN_ANCHOR_TEXT_LENGTH || key.length > 180) return null;
  if (!/[\p{L}\p{N}]/u.test(key)) return null;
  if ((region.confidence ?? 1) < 0.55) return null;
  return {
    key,
    x: region.bbox.x + region.bbox.width / 2,
    y: region.bbox.y + region.bbox.height / 2,
  };
}

function uniqueAnchors(page: ExtractedPdfText['pages'][number] | undefined): Map<string, Anchor> {
  const grouped = new Map<string, Anchor[]>();
  for (const region of page?.evidence.regions || []) {
    const anchor = usableAnchor(region);
    if (!anchor) continue;
    const list = grouped.get(anchor.key) || [];
    list.push(anchor);
    grouped.set(anchor.key, list);
  }
  const unique = new Map<string, Anchor>();
  for (const [key, anchors] of grouped) {
    if (anchors.length === 1) unique.set(key, anchors[0]);
  }
  return unique;
}

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function pageSizesMatch(before: ComparisonPageBox, after: ComparisonPageBox): boolean {
  if (!before || !after || before.width <= 0 || before.height <= 0 || after.width <= 0 || after.height <= 0) return true;
  const widthRatio = Math.abs(after.width - before.width) / Math.max(before.width, after.width);
  const heightRatio = Math.abs(after.height - before.height) / Math.max(before.height, after.height);
  return widthRatio <= 0.001 && heightRatio <= 0.001;
}

export function computeTranslationAlignment(
  pageNumber: number,
  beforePage: ExtractedPdfText['pages'][number] | undefined,
  afterPage: ExtractedPdfText['pages'][number] | undefined,
  beforeBox: ComparisonPageBox,
  afterBox: ComparisonPageBox,
): ComparisonPageAlignment {
  if (!pageSizesMatch(beforeBox, afterBox)) {
    return {
      page: pageNumber,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: 0,
      inlierAnchors: 0,
      confidence: 1,
      method: 'none',
      reason: 'page-size-changed',
    };
  }

  const before = uniqueAnchors(beforePage);
  const after = uniqueAnchors(afterPage);
  const deltas: Array<{ dx: number; dy: number }> = [];
  for (const [key, beforeAnchor] of before) {
    const afterAnchor = after.get(key);
    if (!afterAnchor) continue;
    deltas.push({ dx: beforeAnchor.x - afterAnchor.x, dy: beforeAnchor.y - afterAnchor.y });
  }

  if (deltas.length < 2) {
    return {
      page: pageNumber,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: deltas.length,
      inlierAnchors: deltas.length,
      confidence: 0,
      method: 'none',
      reason: 'insufficient-anchors',
    };
  }

  const dx = median(deltas.map(item => item.dx));
  const dy = median(deltas.map(item => item.dy));
  const magnitude = Math.hypot(dx, dy);
  if (magnitude > MAX_TRANSLATION) {
    return {
      page: pageNumber,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: deltas.length,
      inlierAnchors: 0,
      confidence: 0,
      method: 'none',
      reason: 'insufficient-anchors',
    };
  }

  const inliers = deltas.filter(item => Math.abs(item.dx - dx) <= INLIER_TOLERANCE && Math.abs(item.dy - dy) <= INLIER_TOLERANCE);
  const inlierRatio = inliers.length / deltas.length;
  const enoughInliers = inliers.length >= 2 && inlierRatio >= 0.6;
  const confidence = enoughInliers ? Math.min(1, 0.45 + inlierRatio * 0.35 + Math.min(inliers.length, 6) * 0.04) : 0;

  if (!enoughInliers) {
    return {
      page: pageNumber,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: deltas.length,
      inlierAnchors: inliers.length,
      confidence,
      method: 'none',
      reason: 'insufficient-anchors',
    };
  }

  if (magnitude <= NO_TRANSLATION_EPSILON) {
    return {
      page: pageNumber,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: deltas.length,
      inlierAnchors: inliers.length,
      confidence,
      method: 'text-anchors',
      reason: 'no-translation',
    };
  }

  return {
    page: pageNumber,
    applied: true,
    offsetX: dx,
    offsetY: dy,
    matchedAnchors: deltas.length,
    inlierAnchors: inliers.length,
    confidence,
    method: 'text-anchors',
    reason: 'translation-detected',
  };
}

export function computeTranslationAlignments(
  beforeExtracted: ExtractedPdfText,
  afterExtracted: ExtractedPdfText,
  beforeBoxes: readonly ComparisonPageBox[],
  afterBoxes: readonly ComparisonPageBox[],
): ComparisonPageAlignment[] {
  const pageCount = Math.max(beforeExtracted.pageCount, afterExtracted.pageCount);
  return Array.from({ length: pageCount }, (_, index) => computeTranslationAlignment(
    index + 1,
    beforeExtracted.pages[index],
    afterExtracted.pages[index],
    beforeBoxes[index] || null,
    afterBoxes[index] || null,
  ));
}

export function alignedBbox<T extends { x: number; y: number; width: number; height: number }>(
  bbox: T,
  alignment: ComparisonPageAlignment | undefined,
): T {
  if (!alignment?.applied) return bbox;
  return {
    ...bbox,
    x: Math.min(1, Math.max(0, bbox.x + alignment.offsetX)),
    y: Math.min(1, Math.max(0, bbox.y + alignment.offsetY)),
  };
}
