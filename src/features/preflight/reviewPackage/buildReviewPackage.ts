import { PDFDocument } from 'pdf-lib';
import { sha256Hex as sha256HexBytes } from '../../../lib/sha256';
import type { ExtractedPdfText } from '../preflightTypes';
import { stablePreflightId } from '../pdfTextExtraction';
import type {
  PreflightReviewPackage,
  ReviewPackagePageImage,
  ReviewPackagePreset,
  ReviewPackageProgress,
} from './reviewPackageTypes';

const MEBIBYTE = 1024 * 1024;
export const REVIEW_PACKAGE_TARGET_BYTES = 35 * MEBIBYTE;
export const REVIEW_PACKAGE_HARD_LIMIT_BYTES = 42 * MEBIBYTE;

type RenderPage = {
  getViewport: (options: { scale: number }) => { width: number; height: number };
  render: (options: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void> };
};

type RenderDocument = {
  numPages: number;
  getPage: (page: number) => Promise<RenderPage>;
  destroy?: () => Promise<void>;
};

type RenderPdfJs = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (source: { data: Uint8Array }) => { promise: Promise<RenderDocument> };
};

export type ReviewPackageRenderAttempt = {
  dpi: number;
  quality: number;
};

const ATTEMPTS_BY_PRESET: Record<ReviewPackagePreset, readonly ReviewPackageRenderAttempt[]> = {
  'small-text': [
    { dpi: 240, quality: 0.84 },
    { dpi: 220, quality: 0.80 },
    { dpi: 200, quality: 0.76 },
    { dpi: 180, quality: 0.72 },
  ],
  'maximum-compression': [
    { dpi: 220, quality: 0.78 },
    { dpi: 200, quality: 0.74 },
    { dpi: 180, quality: 0.70 },
  ],
  'structure-preserving': [
    { dpi: 240, quality: 0.88 },
    { dpi: 220, quality: 0.84 },
    { dpi: 200, quality: 0.80 },
  ],
};

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('취소됨', 'AbortError');
}

async function defaultPdfJs(): Promise<RenderPdfJs> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
  return pdfjs as unknown as RenderPdfJs;
}

function canvasJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PDF 페이지 JPEG 압축에 실패했습니다.')), 'image/jpeg', quality);
  });
}

async function sha256Hex(value: Blob | Uint8Array): Promise<string> {
  const bytes = value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value;
  return sha256HexBytes(bytes);
}

function evidenceJson(extracted: ExtractedPdfText) {
  return {
    schemaVersion: 1,
    pageCount: extracted.pageCount,
    pages: extracted.pages.map(page => ({
      page: page.page,
      fullText: page.text,
      normalizedText: page.normalizedText,
      evidenceId: page.evidence.id,
      source: page.evidence.kind,
      confidence: page.evidence.confidence,
      blocks: (page.evidence.regions ?? []).map(region => ({
        evidenceId: region.id,
        text: region.text,
        normalizedText: region.normalizedText,
        compactText: region.compactText,
        spacingClass: region.spacingClass,
        source: region.source ?? page.evidence.kind,
        confidence: region.confidence,
        bbox: region.bbox,
      })),
    })),
    ocr: extracted.ocr,
  };
}

async function renderAttempt(
  sourceBytes: Uint8Array,
  pdfjs: RenderPdfJs,
  attempt: ReviewPackageRenderAttempt,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: ReviewPackageProgress) => void;
  },
): Promise<{ pdf: Blob; pageImages: ReviewPackagePageImage[]; pageCount: number }> {
  const sourceCopy = sourceBytes.slice();
  const sourceDocument = await pdfjs.getDocument({ data: sourceCopy }).promise;
  const output = await PDFDocument.create();
  const pageImages: ReviewPackagePageImage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= sourceDocument.numPages; pageNumber += 1) {
      abortIfNeeded(options.signal);
      options.onProgress?.({
        phase: 'render',
        message: `검수용 PDF 압축 중 · ${pageNumber}/${sourceDocument.numPages}페이지`,
        completed: pageNumber - 1,
        total: sourceDocument.numPages,
      });
      const sourcePage = await sourceDocument.getPage(pageNumber);
      const baseViewport = sourcePage.getViewport({ scale: 1 });
      const viewport = sourcePage.getViewport({ scale: attempt.dpi / 72 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('PDF 페이지 렌더링 Canvas를 만들지 못했습니다.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await sourcePage.render({ canvasContext: context, viewport }).promise;
      const jpeg = await canvasJpeg(canvas, attempt.quality);
      const embedded = await output.embedJpg(await jpeg.arrayBuffer());
      const outputPage = output.addPage([baseViewport.width, baseViewport.height]);
      outputPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: baseViewport.width,
        height: baseViewport.height,
      });
      pageImages.push({
        page: pageNumber,
        name: `page-${String(pageNumber).padStart(4, '0')}.jpg`,
        mimeType: 'image/jpeg',
        width: canvas.width,
        height: canvas.height,
        blob: jpeg,
      });
      canvas.width = 1;
      canvas.height = 1;
    }
    const bytes = await output.save({ useObjectStreams: true, addDefaultPage: false });
    return {
      pdf: new Blob([bytes], { type: 'application/pdf' }),
      pageImages,
      pageCount: sourceDocument.numPages,
    };
  } finally {
    await sourceDocument.destroy?.();
  }
}

export async function buildPreflightReviewPackage(
  source: Blob & { name?: string },
  extracted: ExtractedPdfText,
  options: {
    preset?: ReviewPackagePreset;
    attempts?: readonly ReviewPackageRenderAttempt[];
    targetBytes?: number;
    hardLimitBytes?: number;
    promptVersion?: number;
    resultSchemaVersion?: number;
    signal?: AbortSignal;
    pdfjs?: RenderPdfJs;
    now?: () => Date;
    onProgress?: (progress: ReviewPackageProgress) => void;
  } = {},
): Promise<PreflightReviewPackage> {
  if (typeof document === 'undefined') throw new Error('검수용 PDF 패키지는 브라우저에서 생성해야 합니다.');
  abortIfNeeded(options.signal);
  const preset = options.preset ?? 'small-text';
  const attempts = options.attempts?.length ? options.attempts : ATTEMPTS_BY_PRESET[preset];
  const targetBytes = options.targetBytes ?? REVIEW_PACKAGE_TARGET_BYTES;
  const hardLimitBytes = options.hardLimitBytes ?? REVIEW_PACKAGE_HARD_LIMIT_BYTES;
  const sourceBytes = new Uint8Array(await source.arrayBuffer());
  const originalSha256 = await sha256Hex(sourceBytes);
  const pdfjs = options.pdfjs ?? await defaultPdfJs();
  options.onProgress?.({ phase: 'analyze', message: '검수 패키지 구성 확인 중', completed: 0, total: attempts.length });

  let selected: Awaited<ReturnType<typeof renderAttempt>> | null = null;
  let selectedAttempt: ReviewPackageRenderAttempt | null = null;
  for (let index = 0; index < attempts.length; index += 1) {
    abortIfNeeded(options.signal);
    const attempt = attempts[index];
    selected = await renderAttempt(sourceBytes, pdfjs, attempt, options);
    selectedAttempt = attempt;
    options.onProgress?.({
      phase: 'compress',
      message: selected.pdf.size <= targetBytes
        ? '검수용 PDF 용량 목표를 충족했습니다.'
        : `용량을 더 줄이는 중 · ${(selected.pdf.size / MEBIBYTE).toFixed(1)}MB`,
      completed: index + 1,
      total: attempts.length,
    });
    if (selected.pdf.size <= targetBytes) break;
  }
  if (!selected || !selectedAttempt) throw new Error('검수용 PDF를 생성하지 못했습니다.');

  const textEvidence = new Blob([JSON.stringify(evidenceJson(extracted))], { type: 'application/json' });
  const combinedBytes = selected.pdf.size + textEvidence.size;
  if (selected.pageCount !== extracted.pageCount) {
    throw new Error('압축된 PDF의 페이지 수가 추출한 텍스트 페이지 수와 다릅니다.');
  }
  if (combinedBytes > hardLimitBytes) {
    throw new Error(`검수 패키지가 ${(hardLimitBytes / MEBIBYTE).toFixed(0)}MB 제한을 초과했습니다. 문서를 나누거나 화질을 낮춰 주세요.`);
  }
  const packageSha256 = await sha256Hex(selected.pdf);
  const createdAt = (options.now?.() ?? new Date()).toISOString();
  const manifestBase = {
    originalSha256,
    packageSha256,
    pageCount: selected.pageCount,
    renderDpi: selectedAttempt.dpi,
    jpegQuality: selectedAttempt.quality,
    preset,
    promptVersion: options.promptVersion ?? 3,
    resultSchemaVersion: options.resultSchemaVersion ?? 1,
  };
  options.onProgress?.({ phase: 'verify', message: '검수 패키지 무결성 확인 중', completed: 1, total: 1 });
  return {
    manifest: {
      schemaVersion: 1,
      packageId: stablePreflightId('review_package', manifestBase),
      originalFileName: source.name || 'document.pdf',
      originalSha256,
      packageSha256,
      pageCount: selected.pageCount,
      originalBytes: source.size,
      packagedPdfBytes: selected.pdf.size,
      textEvidenceBytes: textEvidence.size,
      combinedBytes,
      renderDpi: selectedAttempt.dpi,
      jpegQuality: selectedAttempt.quality,
      preset,
      promptVersion: options.promptVersion ?? 3,
      resultSchemaVersion: options.resultSchemaVersion ?? 1,
      createdAt,
    },
    reviewPdf: selected.pdf,
    textEvidence,
    extractedText: extracted,
    pageImages: selected.pageImages,
  };
}
