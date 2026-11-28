import type { AnimationClip, EffectParams, LayerEffectId, SceneGraph } from './types';

export type GifFrameRenderMode = 'scene' | 'region';

export function selectGifFrameRenderMode(options: {
  layerMode: boolean;
  sceneReady: boolean;
  regionReady: boolean;
}): GifFrameRenderMode | null {
  if (options.layerMode) return options.sceneReady ? 'scene' : null;
  return options.regionReady ? 'region' : null;
}

export function sceneHasDrawableRuntimeNode(scene: SceneGraph, hasRuntimeAsset: (assetId: string) => boolean) {
  const assetById = new Map(scene.assets.map(asset => [asset.id, asset]));
  return scene.nodes.some(node => {
    if (!node.assetId || !hasRuntimeAsset(node.assetId)) return false;
    const asset = assetById.get(node.assetId);
    return asset?.source.kind === 'runtime' && (asset.source.role === 'layer' || asset.source.role === 'element');
  });
}

export interface NodeSelectionResult {
  selectedNodeIds: string[];
  anchorNodeId: string;
}

export function updateNodeSelection(
  orderedNodeIds: readonly string[],
  selectedNodeIds: readonly string[],
  nodeId: string,
  anchorNodeId: string | null,
  options: { toggle: boolean; range: boolean },
): NodeSelectionResult {
  if (!orderedNodeIds.includes(nodeId)) return { selectedNodeIds: [...selectedNodeIds], anchorNodeId: nodeId };
  if (options.range && anchorNodeId && orderedNodeIds.includes(anchorNodeId)) {
    const start = orderedNodeIds.indexOf(anchorNodeId);
    const end = orderedNodeIds.indexOf(nodeId);
    const range = orderedNodeIds.slice(Math.min(start, end), Math.max(start, end) + 1);
    return {
      selectedNodeIds: options.toggle ? [...new Set([...selectedNodeIds, ...range])] : range,
      anchorNodeId,
    };
  }
  if (options.toggle) {
    return {
      selectedNodeIds: selectedNodeIds.includes(nodeId)
        ? selectedNodeIds.filter(id => id !== nodeId)
        : [...selectedNodeIds, nodeId],
      anchorNodeId: nodeId,
    };
  }
  return { selectedNodeIds: [nodeId], anchorNodeId: nodeId };
}

export function clampClipTiming(startMs: number, durationMs: number, projectDurationMs: number) {
  const safeProjectDuration = Math.max(100, Math.round(projectDurationMs));
  const safeDuration = Math.min(safeProjectDuration, Math.max(100, Math.round(durationMs)));
  return {
    startMs: Math.min(safeProjectDuration - safeDuration, Math.max(0, Math.round(startMs))),
    durationMs: safeDuration,
  };
}

export function moveClipBy(clip: AnimationClip, deltaMs: number, projectDurationMs: number) {
  return { ...clip, ...clampClipTiming(clip.startMs + deltaMs, clip.durationMs, projectDurationMs) };
}

export function resizeClipBy(clip: AnimationClip, deltaMs: number, projectDurationMs: number) {
  return { ...clip, ...clampClipTiming(clip.startMs, clip.durationMs + deltaMs, projectDurationMs) };
}

export function defaultLayerEffectParams(effectId: LayerEffectId): EffectParams {
  switch (effectId) {
    case 'text-flash': return { intensity: 1, color: '#ffffff' };
    case 'layer-light-sweep': return { direction: 'ltr', width: 0.24, opacity: 0.8, blur: 8, angleDeg: -18, color: '#ffffff' };
    case 'count-up': return {
      start: 0, end: 100, decimals: 0, thousandsSeparator: ',', prefix: '', suffix: '', valueEasing: 'ease-out',
      textStyle: { fontFamily: 'sans-serif', fontSize: 32, fontWeight: '700', fontStyle: 'normal', color: '#111827', textAlign: 'center', textBaseline: 'middle' },
    };
    case 'pop-bounce': return { intensity: 1 };
    case 'slide-in': return { direction: 'left', distance: 80 };
    case 'fade-in': return {};
    case 'shake': return { direction: 'horizontal', distance: 12, cycles: 2.5 };
    case 'glow-pulse': return { intensity: 1, color: '#ffffff' };
  }
}

export function createLayerAnimationClip(
  effectId: LayerEffectId,
  nodeIds: readonly string[],
  startMs: number,
  durationMs: number,
  projectDurationMs: number,
  id = `clip:${crypto.randomUUID()}`,
): AnimationClip {
  const timing = clampClipTiming(startMs, durationMs, projectDurationMs);
  return {
    id,
    targetNodeIds: [...new Set(nodeIds)],
    presetId: effectId,
    ...timing,
    easing: 'ease-out',
    params: defaultLayerEffectParams(effectId),
  };
}

export function duplicateAnimationClip(clip: AnimationClip, projectDurationMs: number, id = `clip:${crypto.randomUUID()}`) {
  const desiredStart = clip.startMs + Math.min(200, Math.max(50, Math.round(clip.durationMs / 4)));
  return {
    ...clip,
    id,
    ...clampClipTiming(desiredStart, clip.durationMs, projectDurationMs),
    targetNodeIds: [...clip.targetNodeIds],
    params: JSON.parse(JSON.stringify(clip.params)) as EffectParams,
  };
}
