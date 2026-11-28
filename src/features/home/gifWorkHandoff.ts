import type {
  SerializedEditorState,
  WorkflowArtifact,
  WorkflowStep,
} from '../assistant/core/capabilityTypes';
import { LAYER_EFFECT_DEFINITIONS } from '../gif-studio/model/layerEffects';
import { GIF_PRESET_DEFINITIONS } from '../gif-studio/model/presets';
import type { GifPresetId, LayerEffectId } from '../gif-studio/model/types';

export type GifWorkMode = 'design' | 'video';

export type GifWorkSettings = {
  width?: number;
  fps?: number;
  loopCount?: number;
  presetId?: GifPresetId;
  effectId?: LayerEffectId;
  targetLayer?: string;
  durationMs?: number;
  countFrom?: number;
  countTo?: number;
  prefix?: string;
  suffix?: string;
  startMs?: number;
  endMs?: number;
};

export type GifWorkHandoff = {
  requestId: string;
  workflowId?: string;
  stepId?: string;
  completionSignal?: string;
  mode: GifWorkMode;
  files: File[];
  settings: GifWorkSettings;
};

export type GifWorkflowHandoff = GifWorkHandoff & {
  workflowId: string;
  stepId: string;
  completionSignal: string;
};

export function hasGifWorkflowCompletionContext(
  handoff: GifWorkHandoff | null | undefined,
): handoff is GifWorkflowHandoff {
  return Boolean(handoff?.workflowId && handoff.stepId && handoff.completionSignal);
}

export type ViewerWorkHandoff = {
  requestId: string;
  workflowId?: string;
  stepId?: string;
  completionSignal?: string;
  file: File;
};

export type ViewerWorkflowCompletion = {
  workflowId: string;
  stepId: string;
  completionSignal: string;
};

const REGION_PRESET_IDS = new Set<GifPresetId>(GIF_PRESET_DEFINITIONS.map(preset => preset.id));
const LAYER_EFFECT_IDS = new Set<LayerEffectId>(LAYER_EFFECT_DEFINITIONS.map(effect => effect.id));
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mpeg', 'mpg']);

function extensionOf(name: string) {
  return name.split('.').pop()?.toLowerCase() || '';
}

function boundedInteger(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function boundedNumber(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(maximum, Math.max(minimum, value));
}

function boundedString(value: unknown, maximum: number) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, maximum) : undefined;
}

export function workflowArtifactToFile(artifact: WorkflowArtifact): File {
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

export function normalizeGifWorkSettings(
  mode: GifWorkMode,
  state: SerializedEditorState,
): GifWorkSettings {
  const presetId = REGION_PRESET_IDS.has(state.presetId as GifPresetId)
    ? state.presetId as GifPresetId
    : undefined;
  const effectId = LAYER_EFFECT_IDS.has(state.effectId as LayerEffectId)
    ? state.effectId as LayerEffectId
    : undefined;
  const startSeconds = boundedNumber(state.startSeconds, 0, 30_000);
  const endSeconds = boundedNumber(state.endSeconds, 0, 30_000);
  const loop = typeof state.loop === 'boolean' ? state.loop : undefined;

  return {
    width: boundedInteger(state.width, 2, mode === 'video' ? 1600 : 860),
    fps: boundedInteger(state.fps, 1, 60),
    loopCount: loop === undefined ? undefined : loop ? 0 : 1,
    presetId,
    effectId,
    targetLayer: boundedString(state.targetLayer, 128),
    durationMs: boundedInteger(state.durationMs, 600, 4000),
    countFrom: boundedNumber(state.countFrom, -1_000_000_000_000, 1_000_000_000_000),
    countTo: boundedNumber(state.countTo, -1_000_000_000_000, 1_000_000_000_000),
    prefix: boundedString(state.prefix, 64),
    suffix: boundedString(state.suffix, 64),
    startMs: startSeconds === undefined ? undefined : Math.round(startSeconds * 1000),
    endMs: endSeconds === undefined ? undefined : Math.round(endSeconds * 1000),
  };
}

function inferGifMode(step: WorkflowStep, files: readonly File[]): GifWorkMode {
  if (step.capabilityId === 'video.toGif') return 'video';
  const first = files[0];
  return first && (first.type.startsWith('video/') || VIDEO_EXTENSIONS.has(extensionOf(first.name)))
    ? 'video'
    : 'design';
}

export function createGifWorkflowHandoff(
  workflowId: string,
  step: WorkflowStep,
  artifacts: readonly WorkflowArtifact[],
  requestId: string,
): GifWorkHandoff | null {
  if ((step.capabilityId !== 'gif.create' && step.capabilityId !== 'video.toGif')
    || step.handoff?.status !== 'waiting') return null;

  const files = artifacts.map(workflowArtifactToFile);
  if (files.length === 0) return null;
  const mode = inferGifMode(step, files);
  return {
    requestId,
    workflowId,
    stepId: step.id,
    completionSignal: step.handoff.completionSignal,
    mode,
    files,
    settings: normalizeGifWorkSettings(mode, step.handoff.target.editorState),
  };
}

export function createViewerWorkflowHandoff(
  workflowId: string,
  step: WorkflowStep,
  artifacts: readonly WorkflowArtifact[],
  requestId: string,
): ViewerWorkHandoff | null {
  if (step.capabilityId !== 'file.inspect' || step.handoff?.status !== 'waiting' || !artifacts[0]) return null;
  return {
    requestId,
    workflowId,
    stepId: step.id,
    completionSignal: step.handoff.completionSignal,
    file: workflowArtifactToFile(artifacts[0]),
  };
}
