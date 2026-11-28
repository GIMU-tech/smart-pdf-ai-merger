import type { ExtractedPdfText, ReviewEvidence } from './preflightTypes';

type PdfJsPage = {
  getTextContent: () => Promise<{ items: unknown[] }>;
  getViewport?: (options: { scale: number }) => { width: number; height: number };
};
type PdfJsDocument = { numPages: number; getPage: (page: number) => Promise<PdfJsPage>; destroy?: () => Promise<void> };
export type PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (source: { data: Uint8Array }) => { promise: Promise<PdfJsDocument> };
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).sort().reduce<Record<string, unknown>>((result, key) => {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) result[key] = canonicalize(item);
      return result;
    }, {});
  }
  return value;
}

function hash32(value: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function stablePreflightId(prefix: string, value: unknown): string {
  const source = JSON.stringify(canonicalize(value));
  return `${prefix}_${hash32(source, 0x811c9dc5)}${hash32(source, 0x9e3779b9)}`;
}

export function normalizePreflightText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

type NativeTextItem = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName?: string;
  hasEOL: boolean;
  breakBefore: boolean;
  orientation: 'horizontal' | 'vertical';
};

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nativeTextItems(items: unknown[]): NativeTextItem[] {
  const result: NativeTextItem[] = [];
  let breakBeforeNext = false;
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('str' in item) || typeof item.str !== 'string') continue;
    const source = item as Record<string, unknown>;
    const transform = Array.isArray(source.transform) ? source.transform : [];
    const text = item.str.replace(/[\r\n]+/g, ' ').trim();
    const hasEOL = source.hasEOL === true;
    if (!text) {
      if (hasEOL) breakBeforeNext = true;
      continue;
    }
    const fontSize = Math.max(
      Math.hypot(finite(transform[0]), finite(transform[1])),
      Math.hypot(finite(transform[2]), finite(transform[3])),
      finite(source.height),
      1,
    );
    result.push({
      text,
      x: finite(transform[4]),
      y: finite(transform[5]),
      width: Math.max(0, finite(source.width)),
      height: Math.max(1, finite(source.height, fontSize)),
      fontSize,
      fontName: typeof source.fontName === 'string' ? source.fontName : undefined,
      hasEOL,
      breakBefore: breakBeforeNext,
      orientation: Math.abs(finite(transform[1])) > Math.abs(finite(transform[0])) ? 'vertical' : 'horizontal',
    });
    breakBeforeNext = hasEOL;
  }
  return result;
}

function tokensOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function spacingClass(text: string, gapRatios: number[]): 'normal' | 'uniform-tracking' | 'irregular' | 'unknown' {
  const tokens = tokensOf(text);
  const hangulOnly = tokens.length > 0 && tokens.every(token => /^[가-힣]+$/.test(token));
  if (hangulOnly && tokens.length >= 3 && tokens.every(token => token.length === 1)) return 'uniform-tracking';
  if (hangulOnly && tokens.length >= 2 && tokens.some(token => token.length === 1) && tokens.some(token => token.length > 1)) {
    return 'irregular';
  }
  if (gapRatios.length >= 2) {
    const minimum = Math.min(...gapRatios);
    const maximum = Math.max(...gapRatios);
    if (minimum > 0.28 && maximum / minimum <= 1.65) return 'uniform-tracking';
    if (maximum > 0.55 && maximum > Math.max(0.35, minimum * 2.1)) return 'irregular';
  }
  return tokens.length > 0 ? 'normal' : 'unknown';
}

function buildNativeRegions(
  items: NativeTextItem[],
  page: number,
  pageWidth: number,
  pageHeight: number,
): NonNullable<ReviewEvidence['regions']> {
  const ordered = [...items].sort((left, right) => {
    const yDistance = right.y - left.y;
    const tolerance = Math.max(left.fontSize, right.fontSize) * 0.45;
    return Math.abs(yDistance) > tolerance ? yDistance : left.x - right.x;
  });
  const lines: NativeTextItem[][] = [];
  for (const item of ordered) {
    if (item.orientation === 'vertical' || item.breakBefore) {
      lines.push([item]);
      continue;
    }
    const line = lines.find(candidate => {
      const anchor = candidate[0];
      return anchor.orientation === item.orientation
        && Math.abs(anchor.y - item.y) <= Math.max(anchor.fontSize, item.fontSize) * 0.45;
    });
    if (line) line.push(item);
    else lines.push([item]);
  }

  const segmentedLines = lines.flatMap(line => {
    line.sort((left, right) => left.x - right.x);
    if (line.length < 2 || line[0].orientation === 'vertical') return [line];
    const segments: NativeTextItem[][] = [[line[0]]];
    for (let index = 1; index < line.length; index += 1) {
      const previous = line[index - 1];
      const current = line[index];
      const gap = Math.max(0, current.x - (previous.x + previous.width));
      const ratio = gap / Math.max(previous.fontSize, current.fontSize, 1);
      if (ratio > 8) segments.push([current]);
      else segments[segments.length - 1].push(current);
    }
    return segments;
  });

  return segmentedLines.map((line, lineIndex) => {
    const parts: string[] = [];
    const gapRatios: number[] = [];
    for (let index = 0; index < line.length; index += 1) {
      const current = line[index];
      if (index > 0) {
        const previous = line[index - 1];
        const gap = Math.max(0, current.x - (previous.x + previous.width));
        const ratio = gap / Math.max(previous.fontSize, current.fontSize, 1);
        gapRatios.push(Math.round(ratio * 1000) / 1000);
        if (ratio > 0.28) parts.push(' ');
      }
      parts.push(current.text);
    }
    const text = parts.join('').replace(/[ \t]+/g, ' ').trim();
    const normalizedText = normalizePreflightText(text);
    const tokens = tokensOf(text);
    const left = Math.min(...line.map(item => item.x));
    const bottom = Math.min(...line.map(item => item.y));
    const right = Math.max(...line.map(item => item.x + item.width));
    const top = Math.max(...line.map(item => item.y + item.height));
    const safeWidth = Math.max(pageWidth, right, 1);
    const safeHeight = Math.max(pageHeight, top, 1);
    const normalizedBbox = (itemLeft: number, itemBottom: number, itemRight: number, itemTop: number) => ({
      x: Math.max(0, Math.min(1, itemLeft / safeWidth)),
      y: Math.max(0, Math.min(1, 1 - itemTop / safeHeight)),
      width: Math.max(0, Math.min(1, (itemRight - itemLeft) / safeWidth)),
      height: Math.max(0, Math.min(1, (itemTop - itemBottom) / safeHeight)),
    });
    const bbox = normalizedBbox(left, bottom, right, top);
    return {
      id: stablePreflightId('region', { page, lineIndex, normalizedText, bbox }),
      text,
      normalizedText,
      compactText: text.replace(/\s+/g, ''),
      spacingClass: spacingClass(text, gapRatios),
      gapRatios,
      tokenLengths: tokens.map(token => token.length),
      source: 'native-text' as const,
      confidence: 1,
      dpi: 72,
      bbox,
      fragments: line.map(item => ({
        text: item.text,
        normalizedText: normalizePreflightText(item.text),
        compactText: item.text.replace(/\s+/g, ''),
        bbox: normalizedBbox(item.x, item.y, item.x + item.width, item.y + item.height),
      })),
    };
  }).filter(region => region.text.length > 0);
}

async function defaultPdfJs(): Promise<PdfJsModule> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
  return pdfjs as unknown as PdfJsModule;
}

export async function extractPdfNativeText(
  source: Blob,
  options: { pdfjs?: PdfJsModule; signal?: AbortSignal } = {},
): Promise<ExtractedPdfText> {
  if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('취소됨', 'AbortError');
  const pdfjs = options.pdfjs ?? await defaultPdfJs();
  const data = new Uint8Array(await source.arrayBuffer());
  const document = await pdfjs.getDocument({ data }).promise;
  const pages: ExtractedPdfText['pages'] = [];
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('취소됨', 'AbortError');
      const page = await document.getPage(pageNumber);
      const items = nativeTextItems((await page.getTextContent()).items);
      const viewport = page.getViewport?.({ scale: 1 });
      const regions = buildNativeRegions(items, pageNumber, viewport?.width ?? 0, viewport?.height ?? 0);
      const text = regions.map(region => region.text).join('\n');
      const normalizedText = normalizePreflightText(text);
      const evidence: ReviewEvidence = {
        id: stablePreflightId('evidence', { page: pageNumber, normalizedText }),
        kind: 'native-text',
        page: pageNumber,
        text,
        normalizedText,
        confidence: 1,
        sourceDiffIds: [],
        regions,
      };
      pages.push({ page: pageNumber, text, normalizedText, evidence });
    }
  } finally {
    await document.destroy?.();
  }
  return { pageCount: document.numPages, pages };
}
