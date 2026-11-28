import type { Rect, RuntimeTextMetadata, SceneGraph, SceneNode, SceneTransform } from './types';

export interface RuntimeSceneElementDescriptor {
  id: string;
  parentId: string | null;
  label: string;
  bounds: Rect | null;
  visible: boolean;
  zIndex: number;
  hasAsset: boolean;
  fallback?: boolean;
  opacity?: number;
  text?: RuntimeTextMetadata;
}

const baseTransform = (x: number, y: number): SceneTransform => ({
  x,
  y,
  anchorX: 0,
  anchorY: 0,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0,
  opacity: 1,
});

export function runtimeAssetId(nodeId: string) {
  return `asset:${nodeId}`;
}

/** Converts measured importer descriptors into JSON-only scene metadata. */
export function buildRuntimeScene(
  format: 'psd' | 'svg' | 'html',
  descriptors: readonly RuntimeSceneElementDescriptor[],
): SceneGraph {
  const boundsById = new Map(descriptors.map(descriptor => [descriptor.id, descriptor.bounds]));
  const assets = descriptors.flatMap(descriptor => {
    if (!descriptor.hasAsset || !descriptor.bounds) return [];
    return [{
      id: runtimeAssetId(descriptor.id),
      source: {
        kind: 'runtime' as const,
        format,
        role: format === 'psd' ? 'layer' as const : 'element' as const,
        bounds: { ...descriptor.bounds },
        label: descriptor.label,
        fallback: descriptor.fallback ?? false,
        ...(descriptor.text ? { text: descriptor.text } : {}),
      },
    }];
  });
  const nodes: SceneNode[] = descriptors.map(descriptor => {
    const parentBounds = descriptor.parentId ? boundsById.get(descriptor.parentId) : null;
    const x = descriptor.bounds?.x ?? parentBounds?.x ?? 0;
    const y = descriptor.bounds?.y ?? parentBounds?.y ?? 0;
    return {
      id: descriptor.id,
      parentId: descriptor.parentId,
      assetId: descriptor.hasAsset && descriptor.bounds ? runtimeAssetId(descriptor.id) : null,
      zIndex: descriptor.zIndex,
      visible: descriptor.visible,
      transform: {
        ...baseTransform(x - (parentBounds?.x ?? 0), y - (parentBounds?.y ?? 0)),
        opacity: Math.min(1, Math.max(0, descriptor.opacity ?? 1)),
      },
    };
  });
  return { assets, nodes };
}
