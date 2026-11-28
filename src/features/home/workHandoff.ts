import type {
  WorkflowArtifact,
  WorkflowStep,
} from '../assistant/core/capabilityTypes';
import type { OutputFormat, SplitAxis, SplitStrategy, StitchDirection } from '../images/types';
import type { WorkPlanScalar, WorkPlanStep } from './workPlan';

export type ImageWorkMode = 'resize' | 'stitch' | 'split' | 'html';

export type ImageWorkSettings = {
  width?: number;
  direction?: StitchDirection;
  maxPixels?: number;
  axis?: SplitAxis;
  strategy?: SplitStrategy;
  outputFormat?: OutputFormat;
  htmlText?: string;
  baseUrl?: string;
  createCombinedImage?: boolean;
};

export type ImageWorkHandoff = {
  requestId: string;
  mode: ImageWorkMode;
  files: File[];
  settings: ImageWorkSettings;
  workflowId?: string;
  stepId?: string;
  completionSignal?: string;
};

const MAX_IMAGE_DIMENSION = 32_768;
const MIN_SPLIT_PIXELS = 100;
const parameterAliases = {
  width: ['width', 'targetwidth', 'resizewidth', 'stitchwidth', 'maxwidth'],
  direction: ['direction', 'stitchdirection', 'orientation'],
  maxPixels: ['maxpixels', 'maxpixel', 'splitpixels', 'chunksize', 'segmentsize'],
  axis: ['axis', 'splitaxis', 'orientation'],
  outputFormat: ['outputformat', 'format', 'fileformat', 'extension', 'ext'],
} as const;

function normalizeParameterKey(key: string) {
  return key.trim().toLowerCase().replace(/[^a-z0-9ㄱ-힣]/g, '');
}

function readParameter(
  parameters: Record<string, WorkPlanScalar>,
  aliases: readonly string[],
) {
  for (const [key, value] of Object.entries(parameters)) {
    if (aliases.includes(normalizeParameterKey(key))) return value;
  }
  return undefined;
}

function normalizeInteger(value: WorkPlanScalar | undefined, minimum: number, maximum: number) {
  if (typeof value === 'boolean' || value === null || value === undefined) return undefined;
  const normalized = typeof value === 'string'
    ? value.trim().toLowerCase().replace(/\s*px$/, '')
    : value;
  if (typeof normalized === 'string' && !/^\d+(?:\.\d+)?$/.test(normalized)) return undefined;
  const number = Number(normalized);
  if (!Number.isFinite(number) || number < minimum || number > maximum) return undefined;
  return Math.round(number);
}

function normalizeDirection(value: WorkPlanScalar | undefined): StitchDirection | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = normalizeParameterKey(value);
  if (['vertical', 'v', 'y', 'column', 'portrait', '세로'].includes(normalized)) return 'vertical';
  if (['horizontal', 'h', 'x', 'row', 'landscape', '가로'].includes(normalized)) return 'horizontal';
  return undefined;
}

function normalizeOutputFormat(value: WorkPlanScalar | undefined): OutputFormat | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = normalizeParameterKey(value).replace(/^image/, '');
  if (normalized === 'jpg' || normalized === 'jpe' || normalized === 'jpeg') return 'jpeg';
  if (normalized === 'tif' || normalized === 'tiff') return 'tiff';
  if (['png', 'webp', 'avif', 'gif'].includes(normalized)) return normalized as OutputFormat;
  return undefined;
}

/** Invalid or absent values are omitted so the image workspace keeps its current defaults. */
export function parseImageWorkSettings(step: WorkPlanStep): ImageWorkSettings | null {
  if (step.tool !== 'image.resize' && step.tool !== 'image.stitch' && step.tool !== 'image.split') {
    return null;
  }

  const outputFormat = normalizeOutputFormat(
    readParameter(step.parameters, parameterAliases.outputFormat),
  );

  if (step.tool === 'image.resize') {
    return {
      width: normalizeInteger(
        readParameter(step.parameters, parameterAliases.width),
        1,
        MAX_IMAGE_DIMENSION,
      ),
      outputFormat,
    };
  }

  if (step.tool === 'image.stitch') {
    return {
      width: normalizeInteger(
        readParameter(step.parameters, parameterAliases.width),
        1,
        MAX_IMAGE_DIMENSION,
      ),
      direction: normalizeDirection(
        readParameter(step.parameters, parameterAliases.direction),
      ),
      outputFormat,
    };
  }

  return {
    maxPixels: normalizeInteger(
      readParameter(step.parameters, parameterAliases.maxPixels),
      MIN_SPLIT_PIXELS,
      MAX_IMAGE_DIMENSION,
    ),
    axis: normalizeDirection(
      readParameter(step.parameters, parameterAliases.axis),
    ),
    outputFormat,
  };
}

export function createImageWorkHandoff(
  step: WorkPlanStep,
  files: readonly File[],
  requestId: string,
): ImageWorkHandoff | null {
  const settings = parseImageWorkSettings(step);
  if (!settings) return null;

  return {
    requestId,
    mode: step.tool.slice('image.'.length) as ImageWorkMode,
    files: [...files],
    settings,
  };
}

function artifactFile(artifact: WorkflowArtifact): File {
  if (!artifact.blob) {
    throw new Error(`편집기로 전달할 artifact에 Blob이 없습니다: ${artifact.name}`);
  }
  return new File([artifact.blob], artifact.name, {
    type: artifact.mimeType || artifact.blob.type,
    lastModified: typeof artifact.metadata.lastModified === 'number'
      ? artifact.metadata.lastModified
      : artifact.createdAt,
  });
}

/** Builds the concrete image-editor handoff from the runner's prepared target. */
export function createImageWorkflowHandoff(
  workflowId: string,
  step: WorkflowStep,
  artifacts: readonly WorkflowArtifact[],
  requestId: string,
): ImageWorkHandoff | null {
  if ((step.capabilityId !== 'image.split' && step.capabilityId !== 'html.collect')
    || step.handoff?.status !== 'waiting') return null;

  const settings = step.handoff.target.editorState;
  if (step.capabilityId === 'html.collect') {
    return {
      requestId,
      workflowId,
      stepId: step.id,
      completionSignal: step.handoff.completionSignal,
      mode: 'html',
      files: artifacts.map(artifactFile),
      settings: {
        htmlText: typeof settings.htmlText === 'string' ? settings.htmlText : undefined,
        baseUrl: typeof settings.baseUrl === 'string' ? settings.baseUrl : undefined,
        createCombinedImage: typeof settings.createCombinedImage === 'boolean'
          ? settings.createCombinedImage
          : undefined,
        outputFormat: ['png', 'jpeg', 'webp', 'avif', 'gif', 'tiff'].includes(String(settings.outputFormat))
          ? settings.outputFormat as OutputFormat
          : undefined,
      },
    };
  }

  return {
    requestId,
    workflowId,
    stepId: step.id,
    completionSignal: step.handoff.completionSignal,
    mode: 'split',
    files: artifacts.map(artifactFile),
    settings: {
      maxPixels: typeof settings.maxPixels === 'number' ? settings.maxPixels : undefined,
      axis: settings.axis === 'horizontal' ? 'horizontal' : settings.axis === 'vertical' ? 'vertical' : undefined,
      strategy: ['fixed', 'flow', 'ai-flow', 'manual'].includes(String(settings.strategy))
        ? settings.strategy as SplitStrategy
        : undefined,
      outputFormat: ['png', 'jpeg', 'webp', 'avif', 'gif', 'tiff'].includes(String(settings.outputFormat))
        ? settings.outputFormat as OutputFormat
        : undefined,
    },
  };
}
