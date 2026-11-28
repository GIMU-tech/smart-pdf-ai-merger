import {
  isTrustedLocalBackendUrl,
  resolveLocalBackendUploadBaseUrl,
} from '../pdf/pdfProcessingClient';
import { extractPdfNativeText, normalizePreflightText, stablePreflightId, type PdfJsModule } from './pdfTextExtraction';
import type { ExtractedPdfText, ReviewEvidence } from './preflightTypes';

type OcrLineResponse = {
  id: string;
  text: string;
  confidence: number;
  dpi: number;
  bbox: { x: number; y: number; width: number; height: number };
};

type OcrPageResponse = {
  page: number;
  text: string;
  confidence: number;
  dpi: number;
  lines: OcrLineResponse[];
};

type OcrResponse = {
  success: true;
  engine: string;
  languages: string[];
  pages: OcrPageResponse[];
};

export type LocalOcrProgress = { phase: 'native' | 'ocr'; message: string };

export type LocalOcrMode = 'default' | 'print-comparison';

function normalizedRegionText(value: string): string {
  return normalizePreflightText(value).replace(/\s+/g, '').toLowerCase();
}

export function nativeTextNeedsOcr(text: string, minimumCharacters = 24): boolean {
  const normalized = normalizePreflightText(text);
  if (normalized.length < minimumCharacters) return true;

  const compact = normalized.replace(/\s+/g, '');
  if (!compact) return true;
  if (/\uFFFD|[\uE000-\uF8FF]/u.test(compact)) return true;

  const meaningful = (compact.match(/[\p{L}\p{N}]/gu) || []).length;
  const suspicious = (compact.match(/[ÃÂâð�]/gu) || []).length;
  const punctuationOrSymbols = compact.length - meaningful;
  const meaningfulRatio = meaningful / compact.length;
  const suspiciousRatio = suspicious / compact.length;
  const symbolRatio = punctuationOrSymbols / compact.length;

  // A real PDF text layer should contain a healthy share of letters/numbers.
  // Broken encodings and font-map garbage commonly have a high symbol/mojibake ratio.
  return suspiciousRatio >= 0.04 || meaningfulRatio < 0.48 || symbolRatio > 0.52;
}

function mergeEvidenceRegions(
  nativeRegions: NonNullable<ReviewEvidence['regions']>,
  ocrLines: readonly OcrLineResponse[],
): NonNullable<ReviewEvidence['regions']> {
  const merged = [...nativeRegions];
  for (const line of ocrLines) {
    const key = normalizedRegionText(line.text);
    const centerX = line.bbox.x + line.bbox.width / 2;
    const centerY = line.bbox.y + line.bbox.height / 2;
    const duplicate = merged.some(region => {
      if (normalizedRegionText(region.text) !== key) return false;
      const otherX = region.bbox.x + region.bbox.width / 2;
      const otherY = region.bbox.y + region.bbox.height / 2;
      return Math.abs(centerX - otherX) <= 0.025 && Math.abs(centerY - otherY) <= 0.025;
    });
    if (duplicate) continue;
    merged.push({
      id: line.id,
      text: line.text,
      normalizedText: normalizePreflightText(line.text),
      compactText: line.text.replace(/\s+/g, ''),
      source: 'ocr-text',
      confidence: line.confidence / 100,
      dpi: line.dpi,
      bbox: line.bbox,
    });
  }
  return merged;
}

function validOcrLine(value: unknown): value is OcrLineResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const line = value as Partial<OcrLineResponse>;
  const box = line.bbox;
  return typeof line.id === 'string' && typeof line.text === 'string'
    && typeof line.confidence === 'number' && line.confidence >= 0 && line.confidence <= 100
    && typeof line.dpi === 'number' && line.dpi >= 72 && line.dpi <= 1200
    && Boolean(box) && [box?.x, box?.y, box?.width, box?.height].every(item => typeof item === 'number' && Number.isFinite(item))
    && box!.x >= 0 && box!.y >= 0 && box!.width > 0 && box!.height > 0
    && box!.x <= 1 && box!.y <= 1 && box!.x + box!.width <= 1.01 && box!.y + box!.height <= 1.01;
}

function parseOcrResponse(value: unknown, requestedPages: readonly number[]): OcrResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('로컬 OCR 응답 형식이 올바르지 않습니다.');
  const response = value as Partial<OcrResponse>;
  const requested = new Set(requestedPages);
  if (response.success !== true || typeof response.engine !== 'string' || !Array.isArray(response.languages)
    || !response.languages.every(language => typeof language === 'string') || !Array.isArray(response.pages)) {
    throw new Error('로컬 OCR 응답 형식이 올바르지 않습니다.');
  }
  for (const page of response.pages) {
    if (!page || typeof page !== 'object' || !Number.isInteger(page.page) || !requested.has(page.page)
      || typeof page.text !== 'string' || typeof page.confidence !== 'number' || page.confidence < 0 || page.confidence > 100
      || typeof page.dpi !== 'number' || !Array.isArray(page.lines) || !page.lines.every(validOcrLine)) {
      throw new Error('로컬 OCR 페이지 응답 형식이 올바르지 않습니다.');
    }
  }
  return response as OcrResponse;
}

async function requestLocalOcr(
  source: Blob,
  pages: readonly number[],
  options: { baseUrl?: string; fetch?: typeof fetch; signal?: AbortSignal; dpi?: number; mode?: LocalOcrMode },
): Promise<OcrResponse> {
  const baseUrl = options.baseUrl ?? resolveLocalBackendUploadBaseUrl();
  if (!isTrustedLocalBackendUrl(baseUrl)) {
    throw new Error('로컬 OCR은 localhost 또는 신뢰된 Tailscale 연결에서만 사용할 수 있습니다.');
  }
  const form = new FormData();
  form.append('file', source, typeof File !== 'undefined' && source instanceof File ? source.name : 'document.pdf');
  form.append('pages', JSON.stringify(pages));
  form.append('dpi', String(options.dpi ?? 450));
  form.append('mode', options.mode ?? 'default');
  const response = await (options.fetch ?? fetch)(`${baseUrl}/preflight-ocr`, {
    method: 'POST',
    body: form,
    signal: options.signal,
  });
  const payload = await response.json().catch(() => null) as unknown;
  if (!response.ok) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : `로컬 OCR 요청에 실패했습니다 (${response.status}).`;
    throw new Error(message);
  }
  return parseOcrResponse(payload, pages);
}

export async function extractPdfTextWithLocalOcr(
  source: Blob,
  options: {
    pdfjs?: PdfJsModule;
    signal?: AbortSignal;
    baseUrl?: string;
    fetch?: typeof fetch;
    dpi?: number;
    minNativeCharacters?: number;
    mode?: LocalOcrMode;
    pages?: readonly number[];
    onProgress?: (progress: LocalOcrProgress) => void;
  } = {},
): Promise<ExtractedPdfText> {
  options.onProgress?.({ phase: 'native', message: 'PDF 텍스트 레이어 확인 중' });
  const native = await extractPdfNativeText(source, { pdfjs: options.pdfjs, signal: options.signal });
  const minimum = options.minNativeCharacters ?? 24;
  const requestedPages = options.pages
    ? new Set(options.pages.filter(page => Number.isInteger(page) && page >= 1 && page <= native.pageCount))
    : null;
  const pages = native.pages
    .filter(page => requestedPages
      ? requestedPages.has(page.page)
      : options.mode === 'print-comparison' || nativeTextNeedsOcr(page.normalizedText, minimum))
    .map(page => page.page);
  if (pages.length === 0) return { ...native, ocr: { status: 'not-needed', pages: [], warnings: [] } };
  if (typeof window === 'undefined' && !options.baseUrl) {
    return { ...native, ocr: { status: 'unavailable', pages, warnings: ['브라우저 로컬 OCR 연결을 사용할 수 없는 환경입니다.'] } };
  }

  options.onProgress?.({
    phase: 'ocr',
    message: `${options.mode === 'print-comparison' ? '인쇄물 고정밀' : '작은 글씨'} OCR 처리 중 · ${pages.length}페이지`,
  });
  try {
    const response = await requestLocalOcr(source, pages, options);
    const byPage = new Map(response.pages.map(page => [page.page, page]));
    const mergedPages = native.pages.map(page => {
      const ocrPage = byPage.get(page.page);
      if (!ocrPage) return page;
      const nativeRegions = page.evidence.regions || [];
      const regions = mergeEvidenceRegions(nativeRegions, ocrPage.lines);
      const nativeKeys = new Set(nativeRegions.map(region => normalizedRegionText(region.text)));
      const supplementalOcrText = ocrPage.lines
        .filter(line => !nativeKeys.has(normalizedRegionText(line.text)))
        .map(line => line.text)
        .join('\n');
      const text = [page.text, supplementalOcrText].filter(Boolean).join('\n');
      const normalizedText = normalizePreflightText(text);
      const evidence: ReviewEvidence = {
        id: stablePreflightId('evidence', { page: page.page, normalizedText, engine: response.engine }),
        kind: 'ocr-text',
        page: page.page,
        text,
        normalizedText,
        confidence: Math.max(0, Math.min(1, ocrPage.confidence / 100)),
        sourceDiffIds: [],
        regions,
      };
      return { page: page.page, text, normalizedText, evidence };
    });
    const recognized = response.pages.filter(page => page.text.trim()).map(page => page.page);
    const confidenceValues = response.pages.filter(page => page.text.trim()).map(page => page.confidence / 100);
    return {
      pageCount: native.pageCount,
      pages: mergedPages,
      ocr: {
        status: 'completed',
        engine: response.engine,
        languages: response.languages,
        pages: recognized,
        averageConfidence: confidenceValues.length ? confidenceValues.reduce((sum, value) => sum + value, 0) / confidenceValues.length : 0,
        warnings: recognized.length === pages.length ? [] : ['일부 페이지에서 OCR 문자를 찾지 못했습니다. 해당 페이지는 직접 확인해 주세요.'],
      },
    };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return {
      ...native,
      ocr: {
        status: 'failed',
        pages,
        warnings: [error instanceof Error ? error.message : '로컬 OCR에 실패했습니다.'],
      },
    };
  }
}
