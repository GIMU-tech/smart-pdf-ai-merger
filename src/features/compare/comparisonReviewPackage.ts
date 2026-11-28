import { PDFDocument } from 'pdf-lib';
import type { ExtractedPdfText } from '../preflight/preflightTypes';
import type { ReviewPackagePageImage } from '../preflight/reviewPackage/reviewPackageTypes';
import { stablePreflightId } from '../preflight/pdfTextExtraction';
import { nativeTextNeedsOcr } from '../preflight/localOcrClient';
import {
  alignedBbox,
  computeTranslationAlignments,
  type ComparisonPageAlignment,
  type ComparisonPageBox,
} from './comparisonAlignment';
import {
  alignAfterPageImages,
  detectComparisonVisualDiffPages,
  refineAlignmentsWithImageProjection,
  refineComparisonAlignmentsWithImages,
  renderComparisonDetailImages,
  renderComparisonPageImages,
  type ComparisonDetailImage,
  type ComparisonDetailRegion,
  type ComparisonRenderPreset,
  type ComparisonVisualDiffPage,
} from './comparisonPageRenderer';

const MIB = 1024 * 1024;
export const COMPARISON_PACKAGE_TARGET_BYTES = 18 * MIB;
export const COMPARISON_PACKAGE_HARD_BYTES = 30 * MIB;
export const COMPARISON_PACKAGE_MAX_PAGES_PER_SIDE = 64;
export const COMPARISON_PACKAGE_MAX_DETAIL_REGIONS = 14;
const COMPARISON_PACKAGE_DETAIL_HEADROOM_BYTES = 8 * MIB;

const IMAGE_ATTEMPTS: readonly ComparisonRenderPreset[] = [
  { dpi: 120, quality: 0.72, maxSide: 2800, maxPixels: 7_500_000 },
  { dpi: 108, quality: 0.68, maxSide: 2500, maxPixels: 6_000_000 },
  { dpi: 96, quality: 0.64, maxSide: 2200, maxPixels: 4_800_000 },
];

type LocalDiff = {
  type: string;
  severity?: string;
  desc?: string;
  before?: string;
  bbox?: { x: number; y: number; width: number; height: number };
  textInfo?: { beforeStr?: string; afterStr?: string };
};

export type LocalComparePage = {
  page: number;
  diffs: LocalDiff[];
  pageSummary?: string;
  normalization?: {
    scaleX?: number;
    scaleY?: number;
    offsetX?: number;
    offsetY?: number;
    requestedDPI?: number;
    effectiveDPI?: number;
    contentBoxA?: unknown;
    contentBoxB?: unknown;
  } | null;
};

type ComparisonEvidencePage = {
  evidenceId: string;
  pageBefore: number | null;
  pageAfter: number | null;
  before: {
    text: string;
    normalizedText: string;
    source: string;
    confidence: number;
    pageBox: ComparisonPageBox;
    blocks: Array<{
      evidenceId: string;
      text: string;
      confidence: number;
      bbox: { x: number; y: number; width: number; height: number };
    }>;
  } | null;
  after: {
    text: string;
    normalizedText: string;
    source: string;
    confidence: number;
    pageBox: ComparisonPageBox;
    blocks: Array<{
      evidenceId: string;
      text: string;
      confidence: number;
      bbox: { x: number; y: number; width: number; height: number };
      alignedBbox: { x: number; y: number; width: number; height: number };
    }>;
  } | null;
  geometry: {
    beforePageBox: ComparisonPageBox;
    afterPageBox: ComparisonPageBox;
    widthDeltaPt: number | null;
    heightDeltaPt: number | null;
  };
  alignment: ComparisonPageAlignment;
  normalization: LocalComparePage['normalization'];
  localHints: Array<{
    evidenceId: string;
    type: string;
    severity: string;
    description: string;
    beforeText: string;
    afterText: string;
    bboxNormalized: { x: number; y: number; width: number; height: number } | null;
  }>;
};

export type ComparisonDocumentReviewRequest = {
  schemaVersion: 1;
  promptVersion: 2;
  policy: 'recall-first';
  pageCountBefore: number;
  pageCountAfter: number;
  evidenceIds: string[];
};

export type ComparisonPairReviewPackage = {
  request: ComparisonDocumentReviewRequest;
  manifest: {
    schemaVersion: 1;
    packageId: string;
    beforeFileName: string;
    afterFileName: string;
    pageCountBefore: number;
    pageCountAfter: number;
    renderDpi: number;
    jpegQuality: number;
    beforePdfBytes: number;
    afterPdfBytes: number;
    beforeImageBytes: number;
    afterImageBytes: number;
    evidenceBytes: number;
    detailImageBytes: number;
    detailImageCount: number;
    detailRegions: ComparisonDetailRegion[];
    visualDiffRegionCount: number;
    visualChangedPages: number[];
    modelRouting: ComparisonModelRouting;
    combinedBytes: number;
    localHintCount: number;
    pageAlignments: ComparisonPageAlignment[];
  };
  evidence: Blob;
  beforePageImages: ReviewPackagePageImage[];
  afterPageImages: ReviewPackagePageImage[];
  detailImages: ComparisonDetailImage[];
  alignments: ComparisonPageAlignment[];
};

export type ComparisonModelRoutingCandidate = ComparisonDetailRegion & {
  kind: 'text-mismatch' | 'visual-diff';
};

export type ComparisonModelRouting = {
  initialModel: 'gpt-5.6-luna' | 'gpt-5.6-sol';
  reasoningEffort: 'high';
  reasons: string[];
  mustExplainRegions: ComparisonModelRoutingCandidate[];
};

function finite(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function normalizedHintBbox(
  bbox: LocalDiff['bbox'],
  pageBox: ComparisonPageBox,
  effectiveDpi: number,
): { x: number; y: number; width: number; height: number } | null {
  if (!bbox || !pageBox || effectiveDpi <= 0) return null;
  const pixelWidth = pageBox.width * effectiveDpi / 72;
  const pixelHeight = pageBox.height * effectiveDpi / 72;
  if (pixelWidth <= 0 || pixelHeight <= 0) return null;
  return {
    x: clamp01(finite(bbox.x) / pixelWidth),
    y: clamp01(finite(bbox.y) / pixelHeight),
    width: clamp01(finite(bbox.width) / pixelWidth),
    height: clamp01(finite(bbox.height) / pixelHeight),
  };
}

async function pageBoxes(source: Blob): Promise<ComparisonPageBox[]> {
  const bytes = await source.arrayBuffer();
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: false });
  return doc.getPages().map(page => {
    const box = page.getCropBox ? page.getCropBox() : page.getMediaBox();
    return { width: box.width, height: box.height };
  });
}

function beforeEvidenceSide(page: ExtractedPdfText['pages'][number] | undefined) {
  if (!page) return null;
  return {
    text: page.text,
    normalizedText: page.normalizedText,
    source: page.evidence.kind,
    confidence: page.evidence.confidence,
    pageBox: null as ComparisonPageBox,
    blocks: (page.evidence.regions || []).map((region, index) => ({
      evidenceId: stablePreflightId('before_block', { page: page.page, index, id: region.id, text: region.text }),
      text: region.text,
      confidence: region.confidence,
      bbox: region.bbox,
    })),
  };
}

function afterEvidenceSide(page: ExtractedPdfText['pages'][number] | undefined, alignment: ComparisonPageAlignment | undefined) {
  if (!page) return null;
  return {
    text: page.text,
    normalizedText: page.normalizedText,
    source: page.evidence.kind,
    confidence: page.evidence.confidence,
    pageBox: null as ComparisonPageBox,
    blocks: (page.evidence.regions || []).map((region, index) => ({
      evidenceId: stablePreflightId('after_block', { page: page.page, index, id: region.id, text: region.text }),
      text: region.text,
      confidence: region.confidence,
      bbox: region.bbox,
      alignedBbox: alignedBbox(region.bbox, alignment),
    })),
  };
}

export function createComparisonEvidence(
  beforeExtracted: ExtractedPdfText,
  afterExtracted: ExtractedPdfText,
  beforeBoxes: ComparisonPageBox[],
  afterBoxes: ComparisonPageBox[],
  localResults: readonly LocalComparePage[] = [],
  providedAlignments?: readonly ComparisonPageAlignment[],
) {
  const localByPage = new Map(localResults.map(page => [page.page, page]));
  const alignments = providedAlignments?.length
    ? [...providedAlignments]
    : computeTranslationAlignments(beforeExtracted, afterExtracted, beforeBoxes, afterBoxes);
  const alignmentByPage = new Map(alignments.map(alignment => [alignment.page, alignment]));
  const maxPages = Math.max(beforeExtracted.pageCount, afterExtracted.pageCount);
  const pages: ComparisonEvidencePage[] = [];
  const evidenceIds: string[] = [];
  let localHintCount = 0;

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const beforePage = beforeExtracted.pages[pageNumber - 1];
    const afterPage = afterExtracted.pages[pageNumber - 1];
    const beforeBox = beforeBoxes[pageNumber - 1] || null;
    const afterBox = afterBoxes[pageNumber - 1] || null;
    const local = localByPage.get(pageNumber);
    const alignment = alignmentByPage.get(pageNumber) || {
      page: pageNumber,
      applied: false,
      offsetX: 0,
      offsetY: 0,
      matchedAnchors: 0,
      inlierAnchors: 0,
      confidence: 0,
      method: 'none' as const,
      reason: 'insufficient-anchors' as const,
    };
    const evidenceId = stablePreflightId('pair_page', {
      pageNumber,
      before: beforePage?.normalizedText || '',
      after: afterPage?.normalizedText || '',
      beforeBox,
      afterBox,
    });
    evidenceIds.push(evidenceId);

    const before = beforeEvidenceSide(beforePage);
    const after = afterEvidenceSide(afterPage, alignment);
    if (before) before.pageBox = beforeBox;
    if (after) after.pageBox = afterBox;

    const effectiveDpi = finite(local?.normalization?.effectiveDPI, 0);
    const localHints = (local?.diffs || []).slice(0, 40).map((diff, index) => {
      const hintId = stablePreflightId('hint', {
        pageNumber,
        index,
        type: diff.type,
        desc: diff.desc,
        before: diff.textInfo?.beforeStr || diff.before || '',
        after: diff.textInfo?.afterStr || '',
        bbox: diff.bbox,
      });
      evidenceIds.push(hintId);
      localHintCount += 1;
      return {
        evidenceId: hintId,
        type: diff.type,
        severity: diff.severity || 'medium',
        description: diff.desc || diff.type,
        beforeText: diff.textInfo?.beforeStr || diff.before || '',
        afterText: diff.textInfo?.afterStr || '',
        bboxNormalized: normalizedHintBbox(diff.bbox, beforeBox || afterBox, effectiveDpi),
      };
    });

    for (const block of before?.blocks || []) evidenceIds.push(block.evidenceId);
    for (const block of after?.blocks || []) evidenceIds.push(block.evidenceId);

    pages.push({
      evidenceId,
      pageBefore: beforePage ? pageNumber : null,
      pageAfter: afterPage ? pageNumber : null,
      before,
      after,
      geometry: {
        beforePageBox: beforeBox,
        afterPageBox: afterBox,
        widthDeltaPt: beforeBox && afterBox ? afterBox.width - beforeBox.width : null,
        heightDeltaPt: beforeBox && afterBox ? afterBox.height - beforeBox.height : null,
      },
      alignment,
      normalization: local?.normalization || null,
      localHints,
    });
  }

  return {
    schemaVersion: 1 as const,
    pages,
    evidenceIds: [...new Set(evidenceIds)].slice(0, 2000),
    localHintCount,
    alignments,
  };
}

function totalImageBytes(images: readonly ReviewPackagePageImage[]): number {
  return images.reduce((total, image) => total + image.blob.size, 0);
}

type DetailCandidate = ComparisonDetailRegion & { priority: number };

function visualRegionArea(region: ComparisonVisualDiffPage['regions'][number]): number {
  return region.bbox.width * region.bbox.height;
}

function visualRegionWorthOcr(region: ComparisonVisualDiffPage['regions'][number], alignmentApplied: boolean): boolean {
  const area = visualRegionArea(region);
  const smallLocalizedChange = area <= 0.0075 && Math.min(region.bbox.width, region.bbox.height) <= 0.1;
  const strongLocalizedChange = area <= 0.015 && region.meanDelta >= 70 && region.density >= 0.025;
  if (alignmentApplied) return smallLocalizedChange || strongLocalizedChange;
  return smallLocalizedChange || strongLocalizedChange || (area <= 0.04 && region.meanDelta >= 45);
}

function visualRegionWorthDetail(region: ComparisonVisualDiffPage['regions'][number], alignmentApplied: boolean): boolean {
  const area = visualRegionArea(region);
  if (alignmentApplied) return visualRegionWorthOcr(region, true);
  return area <= 0.04 || region.meanDelta >= 80;
}

function expandedDetailBox(box: { x: number; y: number; width: number; height: number }) {
  const vertical = box.height > box.width * 1.4;
  const width = Math.min(0.36, Math.max(vertical ? 0.08 : 0.12, box.width * 2.6));
  const height = Math.min(0.28, Math.max(vertical ? 0.16 : 0.08, box.height * 4));
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const x = Math.max(0, Math.min(1 - width, centerX - width / 2));
  const y = Math.max(0, Math.min(1 - height, centerY - height / 2));
  return { x, y, width, height };
}

function detailOverlap(left: ComparisonDetailRegion['bbox'], right: ComparisonDetailRegion['bbox']): number {
  const x0 = Math.max(left.x, right.x);
  const y0 = Math.max(left.y, right.y);
  const x1 = Math.min(left.x + left.width, right.x + right.width);
  const y1 = Math.min(left.y + left.height, right.y + right.height);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const smaller = Math.min(left.width * left.height, right.width * right.height);
  return smaller > 0 ? intersection / smaller : 0;
}

function technicalTextPriority(text: string, confidence: number): number {
  const normalized = text.normalize('NFKC').trim();
  if (!normalized) return 0;
  let score = 0;
  if (/\d/.test(normalized)) score += 45;
  if (/\d+\s*[x×X*]\s*\d+/i.test(normalized)) score += 30;
  if (/[A-Z]{1,8}[-_.\/]?[A-Z0-9]*\d[A-Z0-9._\/-]*/.test(normalized)) score += 25;
  if (/barcode|model|quantity|pcs|kg|mm|cm|made in|제조|품번|모델|규격|수량/i.test(normalized)) score += 20;
  if (confidence < 0.8) score += 28;
  if (normalized.length <= 48) score += 8;
  return score;
}

function comparableDetailText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function regionCenter(region: { bbox: { x: number; y: number; width: number; height: number } }) {
  return {
    x: region.bbox.x + region.bbox.width / 2,
    y: region.bbox.y + region.bbox.height / 2,
  };
}

function addSpatialTextMismatchCandidates(
  candidates: DetailCandidate[],
  beforeExtracted: ExtractedPdfText,
  afterExtracted: ExtractedPdfText,
) {
  const pageCount = Math.min(beforeExtracted.pageCount, afterExtracted.pageCount);
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    const beforeRegions = beforeExtracted.pages[pageIndex]?.evidence.regions || [];
    const afterRegions = afterExtracted.pages[pageIndex]?.evidence.regions || [];
    const usedAfter = new Set<number>();
    const pageCandidates: DetailCandidate[] = [];

    for (let beforeIndex = 0; beforeIndex < beforeRegions.length; beforeIndex += 1) {
      const before = beforeRegions[beforeIndex];
      const beforeText = comparableDetailText(before.text);
      if (!beforeText) continue;
      const beforeCenter = regionCenter(before);
      let bestAfterIndex = -1;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (let afterIndex = 0; afterIndex < afterRegions.length; afterIndex += 1) {
        if (usedAfter.has(afterIndex)) continue;
        const after = afterRegions[afterIndex];
        const afterText = comparableDetailText(after.text);
        if (!afterText) continue;
        const afterCenter = regionCenter(after);
        const dx = Math.abs(beforeCenter.x - afterCenter.x);
        const dy = Math.abs(beforeCenter.y - afterCenter.y);
        // Allow a small whole-artboard horizontal shift before the image-based
        // alignment fallback has been calculated. Y matching stays stricter so
        // repeated print labels on neighboring rows are not paired together.
        if (dx > 0.035 || dy > 0.015) continue;
        const distance = dx + dy * 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestAfterIndex = afterIndex;
        }
      }

      if (bestAfterIndex < 0) continue;
      usedAfter.add(bestAfterIndex);
      const after = afterRegions[bestAfterIndex];
      const afterText = comparableDetailText(after.text);
      if (beforeText === afterText) continue;

      const confidence = Math.min(before.confidence ?? 1, after.confidence ?? 1);
      const technical = Math.max(
        technicalTextPriority(before.text, before.confidence ?? 1),
        technicalTextPriority(after.text, after.confidence ?? 1),
      );
      pageCandidates.push({
        id: stablePreflightId('detail_text_mismatch', {
          page: pageIndex + 1,
          beforeIndex,
          afterIndex: bestAfterIndex,
          before: beforeText,
          after: afterText,
          bbox: before.bbox,
        }),
        page: pageIndex + 1,
        label: `문자 불일치 후보: ${before.text} → ${after.text}`.slice(0, 120),
        bbox: expandedDetailBox(before.bbox),
        // High-confidence copy mismatches deserve detail crops even when they
        // contain no numbers/technical keywords (e.g. spacing changes).
        priority: 118 + Math.round(confidence * 20) + Math.min(20, Math.floor(technical / 6)),
      });
    }

    pageCandidates
      .sort((left, right) => right.priority - left.priority)
      .slice(0, 12)
      .forEach(candidate => candidates.push(candidate));
  }
}

export function collectComparisonDetailRegions(
  beforeExtracted: ExtractedPdfText,
  afterExtracted: ExtractedPdfText,
  beforeBoxes: ComparisonPageBox[],
  afterBoxes: ComparisonPageBox[],
  localResults: readonly LocalComparePage[] = [],
  visualDiffPages: readonly ComparisonVisualDiffPage[] = [],
  alignments: readonly ComparisonPageAlignment[] = [],
): ComparisonDetailRegion[] {
  const candidates: DetailCandidate[] = [];
  const alignmentByPage = new Map(alignments.map(alignment => [alignment.page, alignment]));
  for (const page of visualDiffPages) {
    const alignmentApplied = alignmentByPage.get(page.page)?.applied === true;
    for (const region of page.regions.filter(region => visualRegionWorthDetail(region, alignmentApplied)).slice(0, 8)) {
      candidates.push({
        id: stablePreflightId('detail_visual', { page: page.page, bbox: region.bbox, score: Math.round(region.score) }),
        page: page.page,
        label: `픽셀 변화 후보: ${region.label}`.slice(0, 120),
        bbox: expandedDetailBox(region.bbox),
        priority: 150 + Math.min(70, Math.round(region.score / 3)),
      });
    }
  }
  for (const local of localResults) {
    const pageBox = beforeBoxes[local.page - 1] || afterBoxes[local.page - 1] || null;
    const effectiveDpi = finite(local.normalization?.effectiveDPI, 0);
    for (let index = 0; index < Math.min(local.diffs.length, 16); index += 1) {
      const diff = local.diffs[index];
      const bbox = normalizedHintBbox(diff.bbox, pageBox, effectiveDpi);
      if (!bbox) continue;
      candidates.push({
        id: stablePreflightId('detail_hint', { page: local.page, index, bbox, type: diff.type }),
        page: local.page,
        label: (diff.desc || diff.textInfo?.beforeStr || diff.before || diff.type).slice(0, 120),
        bbox: expandedDetailBox(bbox),
        priority: 140,
      });
    }
  }

  addSpatialTextMismatchCandidates(candidates, beforeExtracted, afterExtracted);

  const addTextRegions = (extracted: ExtractedPdfText, role: 'before' | 'after') => {
    for (const page of extracted.pages) {
      for (let index = 0; index < (page.evidence.regions || []).length; index += 1) {
        const region = page.evidence.regions![index];
        const area = region.bbox.width * region.bbox.height;
        if (area <= 0 || area > 0.18) continue;
        const priority = technicalTextPriority(region.text, region.confidence ?? 1);
        if (priority < 40) continue;
        candidates.push({
          id: stablePreflightId('detail_text', { role, page: page.page, index, text: region.text, bbox: region.bbox }),
          page: page.page,
          label: `${role === 'before' ? '원본' : '수정본'} 문자: ${region.text}`.slice(0, 120),
          bbox: expandedDetailBox(region.bbox),
          priority,
        });
      }
    }
  };
  addTextRegions(beforeExtracted, 'before');
  addTextRegions(afterExtracted, 'after');

  const kept: DetailCandidate[] = [];
  for (const candidate of candidates.sort((left, right) => right.priority - left.priority)) {
    if (kept.some(existing => existing.page === candidate.page && detailOverlap(existing.bbox, candidate.bbox) >= 0.62)) continue;
    kept.push(candidate);
    if (kept.length >= COMPARISON_PACKAGE_MAX_DETAIL_REGIONS) break;
  }
  return kept.map(({ priority: _priority, ...region }) => region);
}

function afterDetailRegions(
  regions: readonly ComparisonDetailRegion[],
  alignments: readonly ComparisonPageAlignment[],
): ComparisonDetailRegion[] {
  const byPage = new Map(alignments.map(alignment => [alignment.page, alignment]));
  return regions.map(region => {
    const alignment = byPage.get(region.page);
    if (!alignment?.applied) return region;
    const x = Math.max(0, Math.min(1 - region.bbox.width, region.bbox.x - alignment.offsetX));
    const y = Math.max(0, Math.min(1 - region.bbox.height, region.bbox.y - alignment.offsetY));
    return { ...region, bbox: { ...region.bbox, x, y } };
  });
}

function fitDetailPairsWithinBudget(
  regions: readonly ComparisonDetailRegion[],
  beforeImages: readonly ComparisonDetailImage[],
  afterImages: readonly ComparisonDetailImage[],
  budgetBytes: number,
): { regions: ComparisonDetailRegion[]; images: ComparisonDetailImage[]; bytes: number } {
  const beforeById = new Map(beforeImages.map(image => [image.id, image]));
  const afterById = new Map(afterImages.map(image => [image.id, image]));
  const keptRegions: ComparisonDetailRegion[] = [];
  const images: ComparisonDetailImage[] = [];
  let bytes = 0;
  for (const region of regions) {
    const before = beforeById.get(region.id);
    const after = afterById.get(region.id);
    if (!before || !after) continue;
    const pairBytes = before.blob.size + after.blob.size;
    if (bytes + pairBytes > budgetBytes) continue;
    keptRegions.push(region);
    images.push(before, after);
    bytes += pairBytes;
  }
  return { regions: keptRegions, images, bytes };
}

function routingCandidateKind(region: ComparisonDetailRegion): ComparisonModelRoutingCandidate['kind'] | null {
  if (region.label.startsWith('문자 불일치 후보:')) return 'text-mismatch';
  if (region.label.startsWith('픽셀 변화 후보:')) return 'visual-diff';
  return null;
}

function riskyTextMismatch(label: string): boolean {
  const normalized = label.normalize('NFKC');
  return /(barcode|바코드|qr\b|qrcode|lot\b|제조년월|제조일|유통기한|품번|모델|model\b|규격|치수|dimension|\d+\s*[x×X*]\s*\d+|[A-Z]{1,6}[A-Z0-9._\/-]*\d{5,})/i.test(normalized);
}

export function createComparisonModelRouting(
  beforeExtracted: ExtractedPdfText,
  afterExtracted: ExtractedPdfText,
  detailRegions: readonly ComparisonDetailRegion[],
  alignments: readonly ComparisonPageAlignment[],
): ComparisonModelRouting {
  const reasons: string[] = [];
  const ocrStates = [beforeExtracted.ocr, afterExtracted.ocr];
  if (ocrStates.some(ocr => ocr.status === 'completed' && ocr.pages.length > 0)) reasons.push('ocr-used');
  if (ocrStates.some(ocr => ocr.status === 'failed' || ocr.status === 'unavailable')) reasons.push('ocr-uncertain');
  if (alignments.some(alignment => alignment.reason === 'page-size-changed')) reasons.push('page-size-changed');

  const mustExplainRegions: ComparisonModelRoutingCandidate[] = [];
  for (const region of detailRegions) {
    const kind = routingCandidateKind(region);
    if (!kind) continue;
    const area = region.bbox.width * region.bbox.height;
    if (kind === 'text-mismatch') {
      mustExplainRegions.push({ ...region, kind });
      if (riskyTextMismatch(region.label)) reasons.push('protected-text-change');
      continue;
    }
    // Visual-only evidence is the safety net when native text extraction cannot
    // localize a real visible change. `region.bbox` is an expanded GPT crop, not
    // the raw changed-pixel box, so a genuinely small text edit can occupy about
    // 10% of the page after padding. Keep those crops as must-explain candidates
    // and only drop clearly broad page/artwork regions.
    if (area <= 0.12) mustExplainRegions.push({ ...region, kind });
  }

  const mustExplainPages = new Set(mustExplainRegions.map(region => region.page));
  if (alignments.some(alignment => mustExplainPages.has(alignment.page)
    && alignment.reason === 'insufficient-anchors'
    && !alignment.applied)) {
    reasons.push('low-alignment-confidence');
  }

  return {
    initialModel: reasons.length ? 'gpt-5.6-sol' : 'gpt-5.6-luna',
    reasoningEffort: 'high',
    reasons: [...new Set(reasons)],
    mustExplainRegions: mustExplainRegions.slice(0, 12),
  };
}

export type PrintComparisonOcrPlan = {
  pages: number[];
  skippedPages: number[];
  skipVisualDetailPages: number[];
  visualDiffPages: ComparisonVisualDiffPage[];
  alignments: ComparisonPageAlignment[];
};

export function printComparisonNativeTextNeedsOcr(beforeText: string, afterText: string): boolean {
  // For BEFORE/AFTER comparison, any healthy native text layer is preferable to
  // OCR even when the copy itself changed. OCR remains the fallback for pages
  // that have no usable native text or whose text layer looks corrupted.
  return nativeTextNeedsOcr(beforeText, 1) || nativeTextNeedsOcr(afterText, 1);
}

export async function planPrintComparisonOcrPages(
  beforeFile: File,
  afterFile: File,
  beforeNative: ExtractedPdfText,
  afterNative: ExtractedPdfText,
  options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {},
): Promise<PrintComparisonOcrPlan> {
  const routingPreset: ComparisonRenderPreset = {
    dpi: 84,
    quality: 0.78,
    maxSide: 1800,
    maxPixels: 3_200_000,
  };
  options.onProgress?.('빠른 시각 스캔으로 OCR이 필요한 페이지만 선별 중');
  const [beforeBoxes, afterBoxes, beforeImages, rawAfterImages] = await Promise.all([
    pageBoxes(beforeFile),
    pageBoxes(afterFile),
    renderComparisonPageImages(beforeFile, { prefix: 'before', preset: routingPreset, signal: options.signal }),
    renderComparisonPageImages(afterFile, { prefix: 'after', preset: routingPreset, signal: options.signal }),
  ]);
  const initialAlignments = computeTranslationAlignments(beforeNative, afterNative, beforeBoxes, afterBoxes);
  const alignments = await refineAlignmentsWithImageProjection(beforeImages, rawAfterImages, initialAlignments);
  const afterImages = await alignAfterPageImages(beforeImages, rawAfterImages, alignments, routingPreset.quality);
  const visualDiffPages = await detectComparisonVisualDiffPages(beforeImages, afterImages, {
    sampleSide: 1000,
    maxRegionsPerPage: 6,
    strongThreshold: 30,
  });
  const visualByPage = new Map(visualDiffPages.map(page => [page.page, page]));
  const alignmentByPage = new Map(alignments.map(alignment => [alignment.page, alignment]));
  const maxPages = Math.max(beforeNative.pageCount, afterNative.pageCount);
  const pages: number[] = [];
  const skippedPages: number[] = [];
  const skipVisualDetailPages: number[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const beforePage = beforeNative.pages[page - 1];
    const afterPage = afterNative.pages[page - 1];
    const alignment = alignmentByPage.get(page);
    const visual = visualByPage.get(page);
    const meaningfulVisualForOcr = visual?.regions.some(region => visualRegionWorthOcr(region, alignment?.applied === true)) ?? false;
    const visuallyQuiet = Boolean(visual?.reliable && !meaningfulVisualForOcr);
    const nativeNeedsOcr = printComparisonNativeTextNeedsOcr(
      beforePage?.normalizedText || '',
      afterPage?.normalizedText || '',
    );
    // Healthy native text never needs OCR merely because its contents changed.
    // If native text is missing/broken, OCR only pages where the aligned visual
    // scan still shows a meaningful/uncertain change. Visually identical pages
    // do not benefit from an expensive OCR pass.
    const requiresOcr = nativeNeedsOcr
      && (alignment?.reason === 'page-size-changed' || !visuallyQuiet);
    (requiresOcr ? pages : skippedPages).push(page);
    if (visuallyQuiet && alignment?.reason !== 'page-size-changed') skipVisualDetailPages.push(page);
  }
  options.onProgress?.(
    skippedPages.length
      ? `OCR 최적화 · ${pages.length}페이지 정밀 OCR / ${skippedPages.length}페이지 Native Text·시각 일치로 생략`
      : `OCR 최적화 · ${pages.length}페이지 모두 정밀 OCR 필요`,
  );
  return { pages, skippedPages, skipVisualDetailPages, visualDiffPages, alignments };
}

export async function buildComparisonPairReviewPackage(
  beforeFile: File,
  afterFile: File,
  beforeExtracted: ExtractedPdfText,
  afterExtracted: ExtractedPdfText,
  localResults: readonly LocalComparePage[] = [],
  options: {
    signal?: AbortSignal;
    targetBytes?: number;
    hardLimitBytes?: number;
    onProgress?: (message: string) => void;
    skipVisualDetailPages?: readonly number[];
  } = {},
): Promise<ComparisonPairReviewPackage> {
  if (beforeExtracted.pageCount > COMPARISON_PACKAGE_MAX_PAGES_PER_SIDE
    || afterExtracted.pageCount > COMPARISON_PACKAGE_MAX_PAGES_PER_SIDE) {
    throw new Error(`AI 전체 비교는 파일당 최대 ${COMPARISON_PACKAGE_MAX_PAGES_PER_SIDE}페이지까지 지원합니다.`);
  }
  const targetBytes = options.targetBytes ?? COMPARISON_PACKAGE_TARGET_BYTES;
  const hardLimitBytes = options.hardLimitBytes ?? COMPARISON_PACKAGE_HARD_BYTES;
  options.onProgress?.('페이지 크기와 텍스트 기준점 정리 중');
  const [beforeBoxes, afterBoxes] = await Promise.all([pageBoxes(beforeFile), pageBoxes(afterFile)]);
  const initialAlignments = computeTranslationAlignments(beforeExtracted, afterExtracted, beforeBoxes, afterBoxes);

  let selected: {
    beforeImages: ReviewPackagePageImage[];
    afterImages: ReviewPackagePageImage[];
    preset: ComparisonRenderPreset;
    evidence: Blob;
    evidenceObject: ReturnType<typeof createComparisonEvidence>;
    alignments: ComparisonPageAlignment[];
    combinedBytes: number;
    beforeImageBytes: number;
    afterImageBytes: number;
  } | null = null;

  for (const preset of IMAGE_ATTEMPTS) {
    options.onProgress?.(`AI 비교용 페이지 이미지 준비 중 · 최대 ${preset.maxSide}px`);
    const [beforeImages, rawAfterImages] = await Promise.all([
      renderComparisonPageImages(beforeFile, { prefix: 'before', preset, signal: options.signal, onProgress: options.onProgress }),
      renderComparisonPageImages(afterFile, { prefix: 'after', preset, signal: options.signal, onProgress: options.onProgress }),
    ]);
    options.onProgress?.('텍스트 기준점이 부족한 페이지의 이미지 정렬 확인 중');
    const alignments = await refineComparisonAlignmentsWithImages(beforeImages, rawAfterImages, initialAlignments);
    const evidenceObject = createComparisonEvidence(beforeExtracted, afterExtracted, beforeBoxes, afterBoxes, localResults, alignments);
    const evidence = new Blob([JSON.stringify({ schemaVersion: 1, pages: evidenceObject.pages })], { type: 'application/json' });
    const afterImages = await alignAfterPageImages(beforeImages, rawAfterImages, alignments, preset.quality);
    const beforeImageBytes = totalImageBytes(beforeImages);
    const afterImageBytes = totalImageBytes(afterImages);
    const combinedBytes = beforeImageBytes + afterImageBytes + evidence.size;
    selected = { beforeImages, afterImages, preset, evidence, evidenceObject, alignments, combinedBytes, beforeImageBytes, afterImageBytes };
    if (combinedBytes <= targetBytes) break;
  }

  if (!selected || selected.combinedBytes > hardLimitBytes) {
    throw new Error(`AI 비교용 이미지 패키지가 ${Math.round(hardLimitBytes / MIB)}MiB 제한을 초과했습니다. 문서를 나눠서 비교해 주세요.`);
  }

  options.onProgress?.('정렬된 페이지의 실제 픽셀 변화 후보 압축 중');
  const detectedVisualDiffPages = await detectComparisonVisualDiffPages(selected.beforeImages, selected.afterImages, {
    sampleSide: 1200,
    maxRegionsPerPage: 8,
    strongThreshold: 30,
  });
  const skipVisualDetailPages = new Set(options.skipVisualDetailPages || []);
  const visualDiffPages = detectedVisualDiffPages.filter(page => !skipVisualDetailPages.has(page.page));
  const requestedDetailRegions = collectComparisonDetailRegions(
    beforeExtracted,
    afterExtracted,
    beforeBoxes,
    afterBoxes,
    localResults,
    visualDiffPages,
    selected.alignments,
  );

  let detailImages: ComparisonDetailImage[] = [];
  let detailRegions: ComparisonDetailRegion[] = [];
  let detailImageBytes = 0;
  if (requestedDetailRegions.length) {
    const detailBudget = Math.max(
      0,
      Math.min(hardLimitBytes, targetBytes + COMPARISON_PACKAGE_DETAIL_HEADROOM_BYTES) - selected.combinedBytes,
    );
    if (detailBudget > 0) {
      options.onProgress?.(`작은 글씨/품번/치수 고해상도 상세 비교 준비 중 · 최대 ${requestedDetailRegions.length}영역`);
      const [beforeDetails, afterDetails] = await Promise.all([
        renderComparisonDetailImages(beforeFile, requestedDetailRegions, {
          role: 'before', signal: options.signal, onProgress: options.onProgress,
        }),
        renderComparisonDetailImages(afterFile, afterDetailRegions(requestedDetailRegions, selected.alignments), {
          role: 'after', signal: options.signal, onProgress: options.onProgress,
        }),
      ]);
      const fitted = fitDetailPairsWithinBudget(requestedDetailRegions, beforeDetails, afterDetails, detailBudget);
      detailImages = fitted.images;
      detailRegions = fitted.regions;
      detailImageBytes = fitted.bytes;
      selected.combinedBytes += detailImageBytes;
    }
  }

  const modelRouting = createComparisonModelRouting(
    beforeExtracted,
    afterExtracted,
    detailRegions,
    selected.alignments,
  );

  const packageId = stablePreflightId('comparison_package', {
    beforeName: beforeFile.name,
    afterName: afterFile.name,
    beforeSize: beforeFile.size,
    afterSize: afterFile.size,
    beforePages: beforeExtracted.pageCount,
    afterPages: afterExtracted.pageCount,
    dpi: selected.preset.dpi,
    quality: selected.preset.quality,
    evidenceSize: selected.evidence.size,
    detailImageBytes,
    detailRegions,
    alignments: selected.alignments,
  });
  const request: ComparisonDocumentReviewRequest = {
    schemaVersion: 1,
    promptVersion: 2,
    policy: 'recall-first',
    pageCountBefore: beforeExtracted.pageCount,
    pageCountAfter: afterExtracted.pageCount,
    evidenceIds: selected.evidenceObject.evidenceIds,
  };

  return {
    request,
    manifest: {
      schemaVersion: 1,
      packageId,
      beforeFileName: beforeFile.name,
      afterFileName: afterFile.name,
      pageCountBefore: beforeExtracted.pageCount,
      pageCountAfter: afterExtracted.pageCount,
      renderDpi: selected.preset.dpi,
      jpegQuality: selected.preset.quality,
      beforePdfBytes: 0,
      afterPdfBytes: 0,
      beforeImageBytes: selected.beforeImageBytes,
      afterImageBytes: selected.afterImageBytes,
      evidenceBytes: selected.evidence.size,
      detailImageBytes,
      detailImageCount: detailImages.length,
      detailRegions,
      visualDiffRegionCount: visualDiffPages.reduce((sum, page) => sum + page.regions.length, 0),
      visualChangedPages: visualDiffPages
        .filter(page => !page.reliable || page.regions.length > 0)
        .map(page => page.page),
      modelRouting,
      combinedBytes: selected.combinedBytes,
      localHintCount: selected.evidenceObject.localHintCount,
      pageAlignments: selected.alignments,
    },
    evidence: selected.evidence,
    beforePageImages: selected.beforeImages,
    afterPageImages: selected.afterImages,
    detailImages,
    alignments: selected.alignments,
  };
}
