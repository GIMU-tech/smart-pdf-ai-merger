import type { ReviewPackagePageImage } from '../preflight/reviewPackage/reviewPackageTypes';
import type { ComparisonPageAlignment } from './comparisonAlignment';

export type ComparisonRenderPreset = {
  dpi: number;
  quality: number;
  maxSide: number;
  maxPixels: number;
};

export const DEFAULT_COMPARISON_RENDER_PRESET: ComparisonRenderPreset = {
  dpi: 120,
  quality: 0.72,
  maxSide: 2800,
  maxPixels: 7_500_000,
};

type RenderPage = {
  getViewport: (options: { scale: number }) => { width: number; height: number };
  render: (options: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    transform?: number[];
  }) => { promise: Promise<void> };
};

type RenderDocument = {
  numPages: number;
  getPage: (page: number) => Promise<RenderPage>;
  destroy?: () => Promise<void>;
};

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
}

async function pdfJsDocument(source: Blob): Promise<RenderDocument> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
  return pdfjs.getDocument({ data: new Uint8Array(await source.arrayBuffer()) }).promise as Promise<RenderDocument>;
}

function canvasJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('비교용 페이지 이미지를 만들지 못했습니다.')), 'image/jpeg', quality);
  });
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('비교용 상세 이미지를 만들지 못했습니다.')), 'image/png');
  });
}

export type ComparisonDetailRegion = {
  id: string;
  page: number;
  label: string;
  bbox: { x: number; y: number; width: number; height: number };
};

export type ComparisonDetailImage = {
  id: string;
  page: number;
  role: 'before' | 'after';
  label: string;
  bbox: { x: number; y: number; width: number; height: number };
  name: string;
  mimeType: 'image/png';
  width: number;
  height: number;
  blob: Blob;
};

export type ComparisonVisualDiffRegion = ComparisonDetailRegion & {
  score: number;
  changedPixelRatio: number;
  density: number;
  meanDelta: number;
};

export type ComparisonVisualDiffPage = {
  page: number;
  reliable: boolean;
  changedPixelRatio: number;
  regions: ComparisonVisualDiffRegion[];
};

function safeNormalizedBox(box: ComparisonDetailRegion['bbox']) {
  const x = Math.max(0, Math.min(1, box.x));
  const y = Math.max(0, Math.min(1, box.y));
  const right = Math.max(x, Math.min(1, box.x + box.width));
  const bottom = Math.max(y, Math.min(1, box.y + box.height));
  return { x, y, width: right - x, height: bottom - y };
}

export async function renderComparisonDetailImages(
  source: Blob,
  regions: readonly ComparisonDetailRegion[],
  options: {
    role: 'before' | 'after';
    dpi?: number;
    maxSide?: number;
    maxPixels?: number;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  },
): Promise<ComparisonDetailImage[]> {
  if (!regions.length) return [];
  if (typeof document === 'undefined') throw new Error('비교 상세 이미지 렌더링은 브라우저에서 실행해야 합니다.');
  const dpi = options.dpi ?? 320;
  const maxSide = options.maxSide ?? 1800;
  const maxPixels = options.maxPixels ?? 2_800_000;
  const pdf = await pdfJsDocument(source);
  const output: ComparisonDetailImage[] = [];
  try {
    for (let index = 0; index < regions.length; index += 1) {
      abortIfNeeded(options.signal);
      const region = regions[index];
      if (region.page < 1 || region.page > pdf.numPages) continue;
      const box = safeNormalizedBox(region.bbox);
      if (box.width <= 0 || box.height <= 0) continue;
      options.onProgress?.(`작은 글씨 상세 이미지 준비 중 · ${options.role === 'before' ? '원본' : '수정본'} ${index + 1}/${regions.length}`);
      const page = await pdf.getPage(region.page);
      const base = page.getViewport({ scale: 1 });
      const desiredScale = dpi / 72;
      const desiredCropWidth = Math.max(1, base.width * desiredScale * box.width);
      const desiredCropHeight = Math.max(1, base.height * desiredScale * box.height);
      const limitScale = Math.min(
        1,
        maxSide / Math.max(desiredCropWidth, desiredCropHeight),
        Math.sqrt(maxPixels / Math.max(desiredCropWidth * desiredCropHeight, 1)),
      );
      const viewport = page.getViewport({ scale: desiredScale * limitScale });
      const left = Math.round(box.x * viewport.width);
      const top = Math.round(box.y * viewport.height);
      const width = Math.max(1, Math.min(Math.round(box.width * viewport.width), Math.round(viewport.width) - left));
      const height = Math.max(1, Math.min(Math.round(box.height * viewport.height), Math.round(viewport.height) - top));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('비교 상세 이미지 캔버스를 만들지 못했습니다.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      await page.render({
        canvasContext: context,
        viewport,
        transform: [1, 0, 0, 1, -left, -top],
      }).promise;
      const blob = await canvasPng(canvas);
      output.push({
        id: region.id,
        page: region.page,
        role: options.role,
        label: region.label,
        bbox: box,
        name: `detail-${options.role}-p${String(region.page).padStart(4, '0')}-${String(index + 1).padStart(3, '0')}-${region.id}.png`,
        mimeType: 'image/png',
        width,
        height,
        blob,
      });
      canvas.width = 1;
      canvas.height = 1;
    }
    return output;
  } finally {
    await pdf.destroy?.();
  }
}

export async function renderComparisonPageImages(
  source: Blob,
  options: {
    prefix: 'before' | 'after';
    preset?: ComparisonRenderPreset;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  },
): Promise<ReviewPackagePageImage[]> {
  if (typeof document === 'undefined') throw new Error('비교용 페이지 렌더링은 브라우저에서 실행해야 합니다.');
  const preset = options.preset ?? DEFAULT_COMPARISON_RENDER_PRESET;
  const pdf = await pdfJsDocument(source);
  const images: ReviewPackagePageImage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      abortIfNeeded(options.signal);
      options.onProgress?.(`AI 비교용 ${options.prefix === 'before' ? '원본' : '수정본'} 이미지 준비 중 · ${pageNumber}/${pdf.numPages}`);
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const desiredScale = preset.dpi / 72;
      const desiredWidth = Math.max(1, base.width * desiredScale);
      const desiredHeight = Math.max(1, base.height * desiredScale);
      const limitScale = Math.min(
        1,
        preset.maxSide / Math.max(desiredWidth, desiredHeight),
        Math.sqrt(preset.maxPixels / Math.max(desiredWidth * desiredHeight, 1)),
      );
      const viewport = page.getViewport({ scale: desiredScale * limitScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('비교용 페이지 캔버스를 만들지 못했습니다.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      const blob = await canvasJpeg(canvas, preset.quality);
      images.push({
        page: pageNumber,
        name: `${options.prefix}-page-${String(pageNumber).padStart(4, '0')}.jpg`,
        mimeType: 'image/jpeg',
        width: canvas.width,
        height: canvas.height,
        blob,
      });
      canvas.width = 1;
      canvas.height = 1;
    }
    return images;
  } finally {
    await pdf.destroy?.();
  }
}

async function blobBitmap(blob: Blob): Promise<ImageBitmap> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
  throw new Error('현재 브라우저에서는 비교 이미지 정렬을 지원하지 않습니다.');
}

type RgbaDiffInput = {
  width: number;
  height: number;
  before: Uint8ClampedArray;
  after: Uint8ClampedArray;
  page: number;
  cellSize?: number;
  strongThreshold?: number;
  maxRegions?: number;
};

export function detectVisualDiffRegionsFromRgba(input: RgbaDiffInput): ComparisonVisualDiffPage {
  const width = Math.max(1, Math.floor(input.width));
  const height = Math.max(1, Math.floor(input.height));
  const pixelCount = width * height;
  if (input.before.length < pixelCount * 4 || input.after.length < pixelCount * 4) {
    return { page: input.page, reliable: false, changedPixelRatio: 1, regions: [] };
  }

  const cellSize = Math.max(4, Math.floor(input.cellSize ?? 7));
  const strongThreshold = Math.max(12, Math.floor(input.strongThreshold ?? 30));
  const columns = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const strongCounts = new Uint16Array(columns * rows);
  const deltaSums = new Uint32Array(columns * rows);
  let totalStrong = 0;

  const pixelDelta = (leftOffset: number, rightOffset: number) => Math.max(
    Math.abs(input.before[leftOffset] - input.after[rightOffset]),
    Math.abs(input.before[leftOffset + 1] - input.after[rightOffset + 1]),
    Math.abs(input.before[leftOffset + 2] - input.after[rightOffset + 2]),
  );

  const reversePixelDelta = (afterOffset: number, beforeOffset: number) => Math.max(
    Math.abs(input.after[afterOffset] - input.before[beforeOffset]),
    Math.abs(input.after[afterOffset + 1] - input.before[beforeOffset + 1]),
    Math.abs(input.after[afterOffset + 2] - input.before[beforeOffset + 2]),
  );

  for (let y = 0; y < height; y += 1) {
    const cellY = Math.floor(y / cellSize);
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const directDelta = pixelDelta(offset, offset);
      if (directDelta < strongThreshold) continue;

      // PDF rasterization and JPEG re-encoding can move a 1px antialiased edge
      // without changing the underlying artwork. Match each side against a 3x3
      // neighborhood on the other side and keep only differences that survive
      // in both directions. True additions/removals still remain strong, while
      // subpixel edge noise collapses before connected-component grouping.
      let forwardMin = directDelta;
      let reverseMin = directDelta;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighborOffset = (ny * width + nx) * 4;
          forwardMin = Math.min(forwardMin, pixelDelta(offset, neighborOffset));
          reverseMin = Math.min(reverseMin, reversePixelDelta(offset, neighborOffset));
        }
      }
      const delta = Math.max(forwardMin, reverseMin);
      if (delta < strongThreshold) continue;
      const cellX = Math.floor(x / cellSize);
      const cellIndex = cellY * columns + cellX;
      strongCounts[cellIndex] += 1;
      deltaSums[cellIndex] += delta;
      totalStrong += 1;
    }
  }

  const changedPixelRatio = totalStrong / Math.max(pixelCount, 1);
  const active = new Uint8Array(columns * rows);
  for (let cellY = 0; cellY < rows; cellY += 1) {
    for (let cellX = 0; cellX < columns; cellX += 1) {
      const index = cellY * columns + cellX;
      const count = strongCounts[index];
      const actualWidth = Math.min(cellSize, width - cellX * cellSize);
      const actualHeight = Math.min(cellSize, height - cellY * cellSize);
      const cellPixels = Math.max(1, actualWidth * actualHeight);
      const minimumStrong = Math.max(2, Math.ceil(cellPixels * 0.035));
      const averageDelta = count ? deltaSums[index] / count : 0;
      if (count >= minimumStrong && averageDelta >= strongThreshold + 4) active[index] = 1;
    }
  }

  // Dilate one cell so the two sides of a changed glyph and nearby letters form
  // one review region instead of dozens of tiny boxes.
  const expanded = new Uint8Array(active.length);
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      if (!active[y * columns + x]) continue;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < columns && ny >= 0 && ny < rows) expanded[ny * columns + nx] = 1;
        }
      }
    }
  }

  const visited = new Uint8Array(expanded.length);
  const regions: ComparisonVisualDiffRegion[] = [];
  const maxRegions = Math.max(1, Math.floor(input.maxRegions ?? 8));
  for (let start = 0; start < expanded.length; start += 1) {
    if (!expanded[start] || visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    let minX = columns;
    let minY = rows;
    let maxX = -1;
    let maxY = -1;
    let strongPixels = 0;
    let deltaTotal = 0;
    while (queue.length) {
      const current = queue.pop()!;
      const cy = Math.floor(current / columns);
      const cx = current - cy * columns;
      minX = Math.min(minX, cx);
      minY = Math.min(minY, cy);
      maxX = Math.max(maxX, cx);
      maxY = Math.max(maxY, cy);
      strongPixels += strongCounts[current];
      deltaTotal += deltaSums[current];
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue;
          const next = ny * columns + nx;
          if (!expanded[next] || visited[next]) continue;
          visited[next] = 1;
          queue.push(next);
        }
      }
    }

    if (strongPixels < 4 || maxX < minX || maxY < minY) continue;
    const left = Math.max(0, minX * cellSize - cellSize);
    const top = Math.max(0, minY * cellSize - cellSize);
    const right = Math.min(width, (maxX + 1) * cellSize + cellSize);
    const bottom = Math.min(height, (maxY + 1) * cellSize + cellSize);
    const boxWidth = Math.max(1, right - left);
    const boxHeight = Math.max(1, bottom - top);
    const normalizedArea = (boxWidth * boxHeight) / Math.max(pixelCount, 1);
    if (normalizedArea > 0.32) continue;
    if ((left <= 1 || top <= 1 || right >= width - 1 || bottom >= height - 1)
      && (boxWidth <= cellSize * 3 || boxHeight <= cellSize * 3)) continue;

    const density = strongPixels / Math.max(boxWidth * boxHeight, 1);
    const meanDelta = deltaTotal / Math.max(strongPixels, 1);
    const score = Math.min(220,
      55
      + Math.min(70, Math.sqrt(strongPixels) * 3.2)
      + Math.min(55, density * 520)
      + Math.min(40, (meanDelta - strongThreshold) * 0.7)
      - normalizedArea * 40);
    const bbox = {
      x: left / width,
      y: top / height,
      width: boxWidth / width,
      height: boxHeight / height,
    };
    regions.push({
      id: `visual-diff-p${String(input.page).padStart(4, '0')}-${String(regions.length + 1).padStart(2, '0')}`,
      page: input.page,
      label: `시각 변화 후보 · ${(changedPixelRatio * 100).toFixed(3)}% changed`,
      bbox,
      score,
      changedPixelRatio,
      density,
      meanDelta,
    });
  }

  regions.sort((left, right) => right.score - left.score);
  return {
    page: input.page,
    reliable: true,
    changedPixelRatio,
    regions: regions.slice(0, maxRegions),
  };
}

async function sampledImagePixels(image: ReviewPackagePageImage, sampleSide = 1200) {
  const bitmap = await blobBitmap(image.blob);
  try {
    const aspect = image.width / Math.max(image.height, 1);
    const width = aspect >= 1 ? sampleSide : Math.max(64, Math.round(sampleSide * aspect));
    const height = aspect >= 1 ? Math.max(64, Math.round(sampleSide / aspect)) : sampleSide;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw new Error('시각 변화 분석용 캔버스를 만들지 못했습니다.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return { width, height, data: context.getImageData(0, 0, width, height).data };
  } finally {
    bitmap.close();
  }
}

export async function detectComparisonVisualDiffPages(
  beforeImages: readonly ReviewPackagePageImage[],
  afterImages: readonly ReviewPackagePageImage[],
  options: { sampleSide?: number; maxRegionsPerPage?: number; strongThreshold?: number } = {},
): Promise<ComparisonVisualDiffPage[]> {
  const afterByPage = new Map(afterImages.map(image => [image.page, image]));
  const output: ComparisonVisualDiffPage[] = [];
  for (const before of beforeImages) {
    const after = afterByPage.get(before.page);
    if (!after) {
      output.push({ page: before.page, reliable: false, changedPixelRatio: 1, regions: [] });
      continue;
    }
    try {
      const [left, right] = await Promise.all([
        sampledImagePixels(before, options.sampleSide ?? 1200),
        sampledImagePixels(after, options.sampleSide ?? 1200),
      ]);
      if (left.width !== right.width || left.height !== right.height) {
        output.push({ page: before.page, reliable: false, changedPixelRatio: 1, regions: [] });
        continue;
      }
      output.push(detectVisualDiffRegionsFromRgba({
        width: left.width,
        height: left.height,
        before: left.data,
        after: right.data,
        page: before.page,
        strongThreshold: options.strongThreshold,
        maxRegions: options.maxRegionsPerPage,
      }));
    } catch {
      output.push({ page: before.page, reliable: false, changedPixelRatio: 1, regions: [] });
    }
  }
  return output;
}

type PageProjection = { columns: number[]; rows: number[] };

function projectionShiftScore(reference: readonly number[], target: readonly number[], shift: number): number {
  let dot = 0;
  let referenceEnergy = 0;
  let targetEnergy = 0;
  let samples = 0;
  for (let index = 0; index < reference.length; index += 1) {
    const targetIndex = index - shift;
    if (targetIndex < 0 || targetIndex >= target.length) continue;
    const left = reference[index];
    const right = target[targetIndex];
    dot += left * right;
    referenceEnergy += left * left;
    targetEnergy += right * right;
    samples += 1;
  }
  if (samples < Math.min(reference.length, target.length) * 0.6 || referenceEnergy <= 0 || targetEnergy <= 0) return 0;
  return dot / Math.sqrt(referenceEnergy * targetEnergy);
}

export function estimateProjectionTranslation(
  reference: readonly number[],
  target: readonly number[],
  maxFraction = 0.18,
): { shift: number; normalizedShift: number; score: number; zeroScore: number; improvement: number } {
  if (!reference.length || reference.length !== target.length) {
    return { shift: 0, normalizedShift: 0, score: 0, zeroScore: 0, improvement: 0 };
  }
  const maxShift = Math.max(1, Math.floor(reference.length * maxFraction));
  const zeroScore = projectionShiftScore(reference, target, 0);
  let bestShift = 0;
  let bestScore = zeroScore;
  for (let shift = -maxShift; shift <= maxShift; shift += 1) {
    const score = projectionShiftScore(reference, target, shift);
    if (score > bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }
  return {
    shift: bestShift,
    normalizedShift: bestShift / reference.length,
    score: bestScore,
    zeroScore,
    improvement: bestScore - zeroScore,
  };
}

async function pageProjection(image: ReviewPackagePageImage, sampleSide = 640): Promise<PageProjection> {
  const bitmap = await blobBitmap(image.blob);
  try {
    const aspect = image.width / Math.max(image.height, 1);
    const width = aspect >= 1 ? sampleSide : Math.max(32, Math.round(sampleSide * aspect));
    const height = aspect >= 1 ? Math.max(32, Math.round(sampleSide / aspect)) : sampleSide;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw new Error('이미지 정렬 분석용 캔버스를 만들지 못했습니다.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    const columns = Array.from({ length: width }, () => 0);
    const rows = Array.from({ length: height }, () => 0);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const luminance = pixels[offset] * 0.2126 + pixels[offset + 1] * 0.7152 + pixels[offset + 2] * 0.0722;
        const darkness = Math.max(0, 242 - luminance);
        if (darkness < 8) continue;
        columns[x] += darkness;
        rows[y] += darkness;
      }
    }
    return { columns, rows };
  } finally {
    bitmap.close();
  }
}

export async function refineComparisonAlignmentsWithImages(
  beforeImages: readonly ReviewPackagePageImage[],
  afterImages: readonly ReviewPackagePageImage[],
  alignments: readonly ComparisonPageAlignment[],
): Promise<ComparisonPageAlignment[]> {
  const beforeByPage = new Map(beforeImages.map(image => [image.page, image]));
  const afterByPage = new Map(afterImages.map(image => [image.page, image]));
  const output: ComparisonPageAlignment[] = [];
  for (const alignment of alignments) {
    if (alignment.applied || alignment.reason === 'page-size-changed' || alignment.reason === 'no-translation') {
      output.push(alignment);
      continue;
    }
    const before = beforeByPage.get(alignment.page);
    const after = afterByPage.get(alignment.page);
    if (!before || !after || before.width !== after.width || before.height !== after.height) {
      output.push(alignment);
      continue;
    }
    try {
      const [beforeProjection, afterProjection] = await Promise.all([pageProjection(before), pageProjection(after)]);
      const x = estimateProjectionTranslation(beforeProjection.columns, afterProjection.columns);
      const y = estimateProjectionTranslation(beforeProjection.rows, afterProjection.rows);
      const magnitude = Math.hypot(x.normalizedShift, y.normalizedShift);
      const reliableX = x.score >= 0.86 && (Math.abs(x.normalizedShift) < 0.001 || x.improvement >= 0.012);
      const reliableY = y.score >= 0.86 && (Math.abs(y.normalizedShift) < 0.001 || y.improvement >= 0.012);
      const enoughSignal = reliableX && reliableY && magnitude <= 0.18 && magnitude >= 0.001;
      if (!enoughSignal) {
        output.push(alignment);
        continue;
      }
      output.push({
        ...alignment,
        applied: true,
        offsetX: x.normalizedShift,
        offsetY: y.normalizedShift,
        confidence: Math.min(0.97, Math.max(0.6, (x.score + y.score) / 2)),
        method: 'image-projection',
        reason: 'translation-detected',
      });
    } catch {
      output.push(alignment);
    }
  }
  return output;
}

export async function alignAfterPageImages(
  beforeImages: readonly ReviewPackagePageImage[],
  afterImages: readonly ReviewPackagePageImage[],
  alignments: readonly ComparisonPageAlignment[],
  quality: number,
): Promise<ReviewPackagePageImage[]> {
  const beforeByPage = new Map(beforeImages.map(image => [image.page, image]));
  const alignmentByPage = new Map(alignments.map(alignment => [alignment.page, alignment]));
  const output: ReviewPackagePageImage[] = [];

  for (const image of afterImages) {
    const alignment = alignmentByPage.get(image.page);
    const before = beforeByPage.get(image.page);
    if (!alignment?.applied || !before || before.width !== image.width || before.height !== image.height) {
      output.push(image);
      continue;
    }
    const bitmap = await blobBitmap(image.blob);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('정렬용 페이지 캔버스를 만들지 못했습니다.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(
        bitmap,
        Math.round(alignment.offsetX * canvas.width),
        Math.round(alignment.offsetY * canvas.height),
      );
      const blob = await canvasJpeg(canvas, quality);
      output.push({
        ...image,
        name: `after-page-aligned-${String(image.page).padStart(4, '0')}.jpg`,
        blob,
      });
      canvas.width = 1;
      canvas.height = 1;
    } finally {
      bitmap.close();
    }
  }
  return output;
}

export { refineComparisonAlignmentsWithImages as refineAlignmentsWithImageProjection };
