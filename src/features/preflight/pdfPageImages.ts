import type { PreflightPageImage } from './preflightTypes';

type RenderTask = { promise: Promise<void> };
type RenderPage = {
  getViewport: (options: { scale: number }) => { width: number; height: number };
  render: (options: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => RenderTask;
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

function selectedPages(pageCount: number, maximum: number): number[] {
  if (pageCount <= maximum) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const pages = new Set<number>([1, pageCount]);
  for (let index = 1; pages.size < maximum; index += 1) {
    pages.add(Math.max(1, Math.min(pageCount, Math.round(1 + (index * (pageCount - 1)) / (maximum - 1)))));
  }
  return [...pages].sort((left, right) => left - right).slice(0, maximum);
}

async function defaultPdfJs(): Promise<RenderPdfJs> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
  return pdfjs as unknown as RenderPdfJs;
}

export async function renderPdfPageImages(
  source: Blob,
  options: {
    signal?: AbortSignal;
    pdfjs?: RenderPdfJs;
    maxPages?: number;
    maxWidth?: number;
    quality?: number;
    maxTotalCharacters?: number;
  } = {},
): Promise<PreflightPageImage[]> {
  if (typeof document === 'undefined') return [];
  const pdfjs = options.pdfjs ?? await defaultPdfJs();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await source.arrayBuffer()) }).promise;
  const images: PreflightPageImage[] = [];
  const maximumCharacters = options.maxTotalCharacters ?? 1_150_000;
  let totalCharacters = 0;
  try {
    for (const pageNumber of selectedPages(pdf.numPages, options.maxPages ?? 6)) {
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('취소됨', 'AbortError');
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(2, (options.maxWidth ?? 1200) / Math.max(base.width, 1));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) continue;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      const dataUrl = canvas.toDataURL('image/jpeg', options.quality ?? 0.7);
      if (totalCharacters + dataUrl.length > maximumCharacters) break;
      totalCharacters += dataUrl.length;
      images.push({ page: pageNumber, mimeType: 'image/jpeg', dataUrl, width: canvas.width, height: canvas.height });
      canvas.width = 1;
      canvas.height = 1;
    }
  } finally {
    await pdf.destroy?.();
  }
  return images;
}

