import {
  createDefaultRuntimeTextRenderSpec,
  formatCountUpValue,
  normalizeCountUpParams,
  normalizeRuntimeTextRenderSpec,
} from './layerEffects';
import type {
  AnimationClip,
  AnimationEasing,
  EffectParams,
  GifEffectId,
  RuntimeTextRenderSpec,
  SceneAsset,
  SceneGraph,
  SceneNode,
  SceneTransform,
} from './types';

export interface TransformContribution {
  x?: number;
  y?: number;
  anchorX?: number;
  anchorY?: number;
  scaleX?: number;
  scaleY?: number;
  rotationDeg?: number;
  opacity?: number;
  visible?: boolean;
}

export interface GlowContribution {
  color: string;
  blur: number;
  opacity: number;
}

export interface AlphaSweepContribution {
  clipId: string;
  progress: number;
  width: number;
  angleDeg: number;
  opacity: number;
  blur: number;
  color: string;
  direction: 'ltr' | 'rtl';
}

export interface RuntimeTextReplacement {
  text: string;
  renderSpec: RuntimeTextRenderSpec | null;
}

export interface VisualContribution {
  brightness?: number;
  glows?: GlowContribution[];
  alphaSweeps?: AlphaSweepContribution[];
  textReplacement?: RuntimeTextReplacement;
}

export interface EffectContribution extends TransformContribution {
  visual?: VisualContribution;
}

export interface EvaluatedVisualState {
  brightness: number;
  glows: GlowContribution[];
  alphaSweeps: AlphaSweepContribution[];
  textReplacement: RuntimeTextReplacement | null;
}

export interface ClipEvaluationContext {
  clip: AnimationClip;
  node: SceneNode;
  asset: SceneAsset | null;
  progress: number;
  timeMs: number;
  params: EffectParams;
}

export type ClipEvaluator = (context: ClipEvaluationContext) => EffectContribution;
export type ClipEvaluatorRegistry = Partial<Record<GifEffectId, ClipEvaluator>>;

export interface EvaluatedSceneNode {
  id: string;
  parentId: string | null;
  assetId: string | null;
  zIndex: number;
  visible: boolean;
  localTransform: SceneTransform;
  absoluteTransform: SceneTransform;
  visual: EvaluatedVisualState;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function clamp01(value: number) {
  return clamp(value, 0, 1);
}

function numberParam(params: EffectParams, key: string, fallback: number, min: number, max: number) {
  return typeof params[key] === 'number' ? clamp(params[key] as number, min, max) : fallback;
}

function colorParam(params: EffectParams, fallback = '#ffffff') {
  return typeof params.color === 'string' && params.color.length <= 128 ? params.color : fallback;
}

export function evaluateEasing(easing: AnimationEasing, progress: number) {
  const t = clamp01(progress);
  switch (easing) {
    case 'ease-in': return t * t;
    case 'ease-out': return 1 - (1 - t) * (1 - t);
    case 'ease-in-out': return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
    case 'linear':
    default: return t;
  }
}

function pulse(progress: number) {
  const normalized = clamp01(progress);
  return normalized === 0 || normalized === 1 ? 0 : Math.sin(Math.PI * normalized);
}

export const DEFAULT_LAYER_EFFECT_EVALUATORS: ClipEvaluatorRegistry = {
  'text-flash': ({ progress, params }) => {
    const amount = pulse(progress) * numberParam(params, 'intensity', 1, 0, 1);
    return {
      opacity: 1 - amount * 0.15,
      visual: {
        brightness: 1 + amount * 1.1,
        glows: amount > 0 ? [{ color: colorParam(params), blur: 4 + amount * 28, opacity: amount }] : [],
      },
    };
  },
  'layer-light-sweep': ({ clip, progress, params }) => ({
    visual: {
      alphaSweeps: [{
        clipId: clip.id,
        progress,
        width: numberParam(params, 'width', 0.24, 0.02, 1),
        angleDeg: numberParam(params, 'angleDeg', -18, -80, 80),
        opacity: numberParam(params, 'opacity', 0.8, 0, 1),
        blur: numberParam(params, 'blur', 8, 0, 128),
        color: colorParam(params),
        direction: params.direction === 'rtl' ? 'rtl' : 'ltr',
      }],
    },
  }),
  'count-up': ({ asset, progress, params }) => {
    const normalized = normalizeCountUpParams(params);
    const valueProgress = evaluateEasing(normalized.valueEasing, progress);
    const value = normalized.start + (normalized.end - normalized.start) * valueProgress;
    const importedSpec = asset?.source.kind === 'runtime' ? asset.source.text?.renderSpec ?? null : null;
    const assetBounds = asset?.source.kind === 'runtime' ? asset.source.bounds : null;
    return {
      visual: {
        textReplacement: {
          text: formatCountUpValue(value, normalized),
          renderSpec: normalized.textStyle
            ?? normalizeRuntimeTextRenderSpec(importedSpec)
            ?? createDefaultRuntimeTextRenderSpec(assetBounds),
        },
      },
    };
  },
  'pop-bounce': ({ progress, params }) => {
    const intensity = numberParam(params, 'intensity', 1, 0, 1);
    const scale = progress < 0.7
      ? 0.72 + (1.12 - 0.72) * (progress / 0.7)
      : 1.12 + (1 - 1.12) * ((progress - 0.7) / 0.3);
    return { scaleX: 1 + (scale - 1) * intensity, scaleY: 1 + (scale - 1) * intensity, opacity: clamp01(progress * 2) };
  },
  'slide-in': ({ progress, params }) => {
    const distance = numberParam(params, 'distance', 80, 0, 8192) * (1 - progress);
    switch (params.direction) {
      case 'right': return { x: distance, opacity: progress };
      case 'up': return { y: -distance, opacity: progress };
      case 'down': return { y: distance, opacity: progress };
      case 'left':
      default: return { x: -distance, opacity: progress };
    }
  },
  'fade-in': ({ progress }) => ({ opacity: progress }),
  'shake': ({ progress, params }) => {
    const distance = numberParam(params, 'distance', 12, 0, 512);
    const cycles = numberParam(params, 'cycles', 2.5, 0.5, 20);
    const offset = Math.sin(progress * Math.PI * 2 * cycles) * distance * Math.sin(Math.PI * progress);
    return params.direction === 'vertical' ? { y: offset } : { x: offset };
  },
  'glow-pulse': ({ progress, params }) => {
    const amount = pulse(progress) * numberParam(params, 'intensity', 1, 0, 1);
    return { visual: { glows: amount > 0 ? [{ color: colorParam(params), blur: 4 + amount * 32, opacity: amount }] : [] } };
  },
};

/** Composes a clip contribution onto an immutable base/local transform. */
export function composeTransform(base: SceneTransform, contribution: TransformContribution): SceneTransform {
  return {
    x: base.x + (contribution.x ?? 0),
    y: base.y + (contribution.y ?? 0),
    anchorX: clamp01(contribution.anchorX ?? base.anchorX),
    anchorY: clamp01(contribution.anchorY ?? base.anchorY),
    scaleX: base.scaleX * (contribution.scaleX ?? 1),
    scaleY: base.scaleY * (contribution.scaleY ?? 1),
    rotationDeg: base.rotationDeg + (contribution.rotationDeg ?? 0),
    opacity: clamp01(base.opacity * (contribution.opacity ?? 1)),
  };
}

/** Resolves a child local transform into scene coordinates. */
export function composeParentTransform(parent: SceneTransform, child: SceneTransform): SceneTransform {
  const radians = parent.rotationDeg * Math.PI / 180;
  const scaledX = child.x * parent.scaleX;
  const scaledY = child.y * parent.scaleY;
  return {
    x: parent.x + scaledX * Math.cos(radians) - scaledY * Math.sin(radians),
    y: parent.y + scaledX * Math.sin(radians) + scaledY * Math.cos(radians),
    anchorX: child.anchorX,
    anchorY: child.anchorY,
    scaleX: parent.scaleX * child.scaleX,
    scaleY: parent.scaleY * child.scaleY,
    rotationDeg: parent.rotationDeg + child.rotationDeg,
    opacity: clamp01(parent.opacity * child.opacity),
  };
}

function composeVisual(base: EvaluatedVisualState, contribution: VisualContribution | undefined): EvaluatedVisualState {
  if (!contribution) return base;
  return {
    brightness: base.brightness * clamp(contribution.brightness ?? 1, 0, 8),
    glows: [...base.glows, ...(contribution.glows ?? [])],
    alphaSweeps: [...base.alphaSweeps, ...(contribution.alphaSweeps ?? [])],
    textReplacement: contribution.textReplacement ?? base.textReplacement,
  };
}

const EMPTY_VISUAL = (): EvaluatedVisualState => ({ brightness: 1, glows: [], alphaSweeps: [], textReplacement: null });

/**
 * Evaluates the complete scene from stored base values for the requested time.
 * Clip order is canonical (start time, then id), and no previous frame state is read.
 */
export function evaluateSceneAtTime(
  scene: SceneGraph,
  clips: readonly AnimationClip[],
  timeMs: number,
  registry: ClipEvaluatorRegistry = {},
): EvaluatedSceneNode[] {
  const evaluators = { ...DEFAULT_LAYER_EFFECT_EVALUATORS, ...registry };
  const orderedClips = [...clips].sort((left, right) => left.startMs - right.startMs || left.id.localeCompare(right.id));
  const assetById = new Map(scene.assets.map(asset => [asset.id, asset]));
  const localById = new Map<string, { transform: SceneTransform; visible: boolean; visual: EvaluatedVisualState }>();

  for (const node of scene.nodes) {
    let transform = { ...node.transform };
    let visible = node.visible;
    let visual = EMPTY_VISUAL();
    for (const clip of orderedClips) {
      if (!clip.targetNodeIds.includes(node.id) || timeMs < clip.startMs) continue;
      const evaluator = evaluators[clip.presetId];
      if (!evaluator) continue;
      const progress = evaluateEasing(clip.easing, (timeMs - clip.startMs) / clip.durationMs);
      const contribution = evaluator({
        clip,
        node,
        asset: node.assetId ? assetById.get(node.assetId) ?? null : null,
        progress,
        timeMs,
        params: clip.params,
      });
      transform = composeTransform(transform, contribution);
      visual = composeVisual(visual, contribution.visual);
      if (contribution.visible !== undefined) visible = contribution.visible;
    }
    localById.set(node.id, { transform, visible, visual });
  }

  const nodeById = new Map(scene.nodes.map(node => [node.id, node]));
  const resolved = new Map<string, EvaluatedSceneNode>();
  const resolving = new Set<string>();
  const resolveNode = (node: SceneNode): EvaluatedSceneNode => {
    const cached = resolved.get(node.id);
    if (cached) return cached;
    if (resolving.has(node.id)) throw new Error(`Scene node cycle detected at ${node.id}.`);
    resolving.add(node.id);
    const local = localById.get(node.id)!;
    const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    if (node.parentId && !parent) throw new Error(`Scene node parent not found: ${node.parentId}.`);
    const parentState = parent ? resolveNode(parent) : null;
    const evaluated: EvaluatedSceneNode = {
      id: node.id,
      parentId: node.parentId,
      assetId: node.assetId,
      zIndex: node.zIndex,
      visible: local.visible && (parentState?.visible ?? true),
      localTransform: local.transform,
      absoluteTransform: parentState ? composeParentTransform(parentState.absoluteTransform, local.transform) : { ...local.transform },
      visual: local.visual,
    };
    resolving.delete(node.id);
    resolved.set(node.id, evaluated);
    return evaluated;
  };
  return scene.nodes.map(resolveNode);
}
