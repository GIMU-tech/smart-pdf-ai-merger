import JSZip from 'jszip';
import {
  runImageProcessInMemory,
  type HtmlInput,
  type ImageProcessOperation,
  type ImageProcessOptions,
  type ImageProcessResult,
} from '../../images/imageClient';
import type {
  CapabilityExecutor,
  CapabilityParameters,
  WorkflowArtifact,
} from '../core/capabilityTypes';
import type {
  OutputFormat,
  HtmlCollectorOptions,
  ResizeOptions,
  SplitOptions,
  StitchOptions,
} from '../../images/types';

const OUTPUT_FORMATS = new Set<OutputFormat>(['png', 'jpeg', 'webp', 'avif', 'gif', 'tiff']);
const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

export const DEFAULT_RESIZE_OPTIONS: Readonly<ResizeOptions> = {
  mode: 'width',
  targetWidth: 860,
  outputFormat: 'png',
  quality: 92,
  preventUpscale: false,
};

export const DEFAULT_STITCH_OPTIONS: Readonly<StitchOptions> = {
  direction: 'vertical',
  matchPolicy: 'resize-to-target',
  targetWidth: 860,
  tolerancePx: 0,
  gap: 0,
  background: '#ffffff',
  outputFormat: 'png',
  quality: 92,
  groupByDimension: false,
};

export const DEFAULT_SPLIT_OPTIONS: Readonly<SplitOptions> = {
  axis: 'vertical',
  strategy: 'fixed',
  maxPixels: 1200,
  overlap: 0,
  minLastChunkPixels: 0,
  searchWindow: 160,
  outputFormat: 'png',
  quality: 92,
};

export const DEFAULT_HTML_COLLECTOR_OPTIONS: Readonly<HtmlCollectorOptions> = {
  downloadOriginalImages: true,
  createCombinedImage: false,
  outputFormat: 'png',
  quality: 92,
  includeManifest: true,
};

export type WorkflowImageProcessor = (
  operation: ImageProcessOperation,
  files: File[],
  options: ImageProcessOptions,
  htmlInput?: HtmlInput,
  signal?: AbortSignal,
) => Promise<ImageProcessResult>;

function finiteInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function outputFormat(value: unknown, fallback: OutputFormat): OutputFormat {
  if (value === 'jpg') return 'jpeg';
  return typeof value === 'string' && OUTPUT_FORMATS.has(value as OutputFormat)
    ? value as OutputFormat
    : fallback;
}

export function normalizeResizeParameters(parameters: CapabilityParameters): ResizeOptions {
  return {
    mode: 'width',
    targetWidth: finiteInteger(parameters.width, DEFAULT_RESIZE_OPTIONS.targetWidth!, 1, 32768),
    outputFormat: outputFormat(parameters.outputFormat, DEFAULT_RESIZE_OPTIONS.outputFormat),
    quality: finiteInteger(parameters.quality, DEFAULT_RESIZE_OPTIONS.quality!, 1, 100),
    preventUpscale: parameters.preventUpscale === true,
  };
}

export function normalizeStitchParameters(parameters: CapabilityParameters): StitchOptions {
  const direction = parameters.direction === 'horizontal' ? 'horizontal' : 'vertical';
  const dimension = finiteInteger(parameters.width, DEFAULT_STITCH_OPTIONS.targetWidth!, 1, 32768);
  return {
    direction,
    matchPolicy: 'resize-to-target',
    targetWidth: direction === 'vertical' ? dimension : undefined,
    targetHeight: direction === 'horizontal' ? dimension : undefined,
    tolerancePx: DEFAULT_STITCH_OPTIONS.tolerancePx,
    gap: DEFAULT_STITCH_OPTIONS.gap,
    background: DEFAULT_STITCH_OPTIONS.background,
    outputFormat: outputFormat(parameters.outputFormat, DEFAULT_STITCH_OPTIONS.outputFormat),
    quality: finiteInteger(parameters.quality, DEFAULT_STITCH_OPTIONS.quality!, 1, 100),
    groupByDimension: DEFAULT_STITCH_OPTIONS.groupByDimension,
  };
}

export function normalizeSplitParameters(parameters: CapabilityParameters): SplitOptions {
  const strategy = ['fixed', 'flow', 'ai-flow'].includes(String(parameters.strategy))
    ? parameters.strategy as SplitOptions['strategy']
    : DEFAULT_SPLIT_OPTIONS.strategy;
  return {
    ...DEFAULT_SPLIT_OPTIONS,
    axis: parameters.axis === 'horizontal' ? 'horizontal' : 'vertical',
    strategy,
    maxPixels: finiteInteger(parameters.maxPixels, DEFAULT_SPLIT_OPTIONS.maxPixels, 100, 32768),
    outputFormat: outputFormat(parameters.outputFormat, DEFAULT_SPLIT_OPTIONS.outputFormat),
  };
}

export function normalizeHtmlParameters(parameters: CapabilityParameters): HtmlCollectorOptions {
  return {
    ...DEFAULT_HTML_COLLECTOR_OPTIONS,
    baseUrl: typeof parameters.baseUrl === 'string' && parameters.baseUrl.trim()
      ? parameters.baseUrl.trim()
      : undefined,
    createCombinedImage: parameters.createCombinedImage === true,
    outputFormat: outputFormat(parameters.outputFormat, DEFAULT_HTML_COLLECTOR_OPTIONS.outputFormat),
  };
}

function extensionOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() || '';
}

function imageMimeType(name: string, declaredType = ''): string | undefined {
  if (declaredType.startsWith('image/')) return declaredType;
  return IMAGE_MIME_BY_EXTENSION[extensionOf(name)];
}

function artifactFromBlob(
  fileName: string,
  blob: Blob,
  operation: ImageProcessOperation,
  sourceFiles: readonly string[],
): WorkflowArtifact {
  const mimeType = imageMimeType(fileName, blob.type);
  if (!mimeType) throw new Error(`이미지 결과 형식을 확인할 수 없습니다: ${fileName}`);
  const typedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  return {
    id: crypto.randomUUID(),
    kind: 'file',
    name: fileName,
    mimeType,
    size: typedBlob.size,
    blob: typedBlob,
    metadata: {
      operation: operation === 'html' ? 'html.collect' : `image.${operation}`,
      sourceCount: sourceFiles.length,
      sourceFiles,
    },
    createdAt: Date.now(),
  };
}

export async function imageArtifactsFromProcessResult(
  result: ImageProcessResult,
  operation: ImageProcessOperation,
  sourceFiles: readonly string[],
): Promise<WorkflowArtifact[]> {
  if (!result.success) throw new Error(result.error || '이미지 처리 중 오류가 발생했습니다.');

  if (result.zipBlob) {
    const archive = await JSZip.loadAsync(new Uint8Array(await result.zipBlob.arrayBuffer()));
    const artifacts: WorkflowArtifact[] = [];
    for (const [entryName, entry] of Object.entries(archive.files)) {
      if (entry.dir || entryName.toLowerCase() === 'manifest.json' || !imageMimeType(entryName)) continue;
      const bytes = await entry.async('uint8array');
      artifacts.push(artifactFromBlob(entryName, new Blob([bytes], { type: imageMimeType(entryName) }), operation, sourceFiles));
    }
    if (artifacts.length === 0) throw new Error('ZIP 결과에 사용할 수 있는 이미지가 없습니다.');
    return artifacts;
  }

  const artifacts = (result.files ?? []).flatMap(file => {
    if (!file.blob || !imageMimeType(file.fileName, file.blob.type)) return [];
    return [artifactFromBlob(file.fileName, file.blob, operation, sourceFiles)];
  });
  if (artifacts.length === 0) throw new Error('메모리 이미지 결과를 찾을 수 없습니다.');
  return artifacts;
}

function reportArtifactFromBlob(blob: Blob, imageCount: number, sourceFiles: readonly string[]): WorkflowArtifact {
  const typedBlob = blob.type === 'application/json' ? blob : new Blob([blob], { type: 'application/json' });
  return {
    id: crypto.randomUUID(),
    kind: 'report',
    name: 'manifest.json',
    mimeType: 'application/json',
    size: typedBlob.size,
    blob: typedBlob,
    metadata: {
      operation: 'html.collect',
      imageCount,
      sourceFiles,
    },
    createdAt: Date.now(),
  };
}

export async function htmlArtifactsFromProcessResult(
  result: ImageProcessResult,
  sourceFiles: readonly string[],
): Promise<WorkflowArtifact[]> {
  if (!result.success) throw new Error(result.error || 'HTML 이미지 수집 중 오류가 발생했습니다.');

  const images: WorkflowArtifact[] = [];
  let manifestBlob: Blob | undefined;
  if (result.zipBlob) {
    const archive = await JSZip.loadAsync(new Uint8Array(await result.zipBlob.arrayBuffer()));
    for (const [entryName, entry] of Object.entries(archive.files)) {
      if (entry.dir) continue;
      const bytes = await entry.async('uint8array');
      if (entryName.toLowerCase() === 'manifest.json') {
        manifestBlob = new Blob([bytes], { type: 'application/json' });
      } else if (imageMimeType(entryName)) {
        images.push(artifactFromBlob(
          entryName,
          new Blob([bytes], { type: imageMimeType(entryName) }),
          'html',
          sourceFiles,
        ));
      }
    }
  } else {
    for (const file of result.files ?? []) {
      if (!file.blob || !imageMimeType(file.fileName, file.blob.type)) continue;
      images.push(artifactFromBlob(file.fileName, file.blob, 'html', sourceFiles));
    }
  }

  if (images.length === 0) throw new Error('HTML 수집 결과에 사용할 수 있는 이미지가 없습니다.');
  const fallbackManifest = new Blob([JSON.stringify(
    result.manifest || { operation: 'html', count: images.length },
    null,
    2,
  )], { type: 'application/json' });
  return [...images, reportArtifactFromBlob(manifestBlob ?? fallbackManifest, images.length, sourceFiles)];
}

function artifactFile(artifact: WorkflowArtifact): File {
  if (!artifact.blob) throw new Error(`이미지 artifact에 Blob이 없습니다: ${artifact.id}`);
  return new File([artifact.blob], artifact.name, { type: artifact.mimeType || artifact.blob.type });
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
}

function createImageExecutor(
  operation: 'resize' | 'stitch' | 'split',
  normalize: (parameters: CapabilityParameters) => ResizeOptions | StitchOptions | SplitOptions,
  processor: WorkflowImageProcessor,
): CapabilityExecutor {
  return async (input, context) => {
    throwIfAborted(context.signal);
    const files = input.artifacts.map(artifactFile);
    context.reportProgress({ completed: 0, total: files.length, message: `${files.length}개 이미지 처리 중` });
    const result = await processor(operation, files, normalize(input.parameters), {}, context.signal);
    throwIfAborted(context.signal);
    const artifacts = await imageArtifactsFromProcessResult(
      result,
      operation,
      input.artifacts.map(artifact => artifact.name),
    );
    context.reportProgress({ completed: files.length, total: files.length, message: `${artifacts.length}개 결과 생성 완료` });
    return { artifacts };
  };
}

export function createImageResizeExecutor(
  processor: WorkflowImageProcessor = runImageProcessInMemory,
): CapabilityExecutor {
  return createImageExecutor('resize', normalizeResizeParameters, processor);
}

export function createImageStitchExecutor(
  processor: WorkflowImageProcessor = runImageProcessInMemory,
): CapabilityExecutor {
  return createImageExecutor('stitch', normalizeStitchParameters, processor);
}

export function createImageSplitExecutor(
  processor: WorkflowImageProcessor = runImageProcessInMemory,
): CapabilityExecutor {
  return createImageExecutor('split', normalizeSplitParameters, processor);
}

export function createHtmlCollectExecutor(
  processor: WorkflowImageProcessor = runImageProcessInMemory,
): CapabilityExecutor {
  return async (input, context) => {
    throwIfAborted(context.signal);
    const htmlFile = input.artifacts[0] ? artifactFile(input.artifacts[0]) : null;
    const htmlText = typeof input.parameters.htmlText === 'string' ? input.parameters.htmlText : '';
    const sourceFiles = htmlFile ? [htmlFile.name] : ['inline.html'];
    context.reportProgress({ completed: 0, total: 1, message: 'HTML 이미지 수집 중' });
    const result = await processor(
      'html',
      [],
      normalizeHtmlParameters(input.parameters),
      { htmlFile, htmlText },
      context.signal,
    );
    throwIfAborted(context.signal);
    const artifacts = await htmlArtifactsFromProcessResult(result, sourceFiles);
    throwIfAborted(context.signal);
    context.reportProgress({ completed: 1, total: 1, message: `${artifacts.length - 1}개 이미지 수집 완료` });
    return { artifacts };
  };
}
