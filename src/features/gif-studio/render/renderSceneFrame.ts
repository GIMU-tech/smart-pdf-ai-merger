import { evaluateSceneAtTime, type ClipEvaluatorRegistry, type EvaluatedSceneNode } from '../model/sceneEvaluation';
import type { AnimationClip, RuntimeTextRenderSpec, SceneGraph } from '../model/types';
import { RuntimeSceneAssetStore, type RuntimeSceneAsset } from './runtimeSceneAssetStore';

export interface SceneDrawOperation {
  node: EvaluatedSceneNode;
  order: number;
}

type CompositorCanvas = HTMLCanvasElement | OffscreenCanvas;

export interface SceneCompositorOptions {
  createCanvas?: (width: number, height: number) => CompositorCanvas | null;
  /** User-selected layer mode only: bypass a safe whole-scene composite fallback. */
  ignoreSceneFallback?: boolean;
}

export function computeSceneDrawOperations(nodes: readonly EvaluatedSceneNode[]) {
  return nodes
    .map((node, order): SceneDrawOperation => ({ node, order }))
    .filter(operation => operation.node.visible && operation.node.assetId !== null && operation.node.absoluteTransform.opacity > 0)
    .sort((left, right) => left.node.zIndex - right.node.zIndex || left.order - right.order);
}

function defaultCreateCanvas(width: number, height: number): CompositorCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function drawResolvedAsset(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, asset: Awaited<ReturnType<RuntimeSceneAssetStore['resolve']>>) {
  if (!asset) return;
  if (asset.sourceRect) {
    context.drawImage(
      asset.drawable,
      asset.sourceRect.x,
      asset.sourceRect.y,
      asset.sourceRect.width,
      asset.sourceRect.height,
      0,
      0,
      asset.width,
      asset.height,
    );
  } else {
    context.drawImage(asset.drawable, 0, 0, asset.width, asset.height);
  }
}

function drawReplacementText(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string,
  spec: RuntimeTextRenderSpec,
  width: number,
  height: number,
) {
  context.font = `${spec.fontStyle} ${spec.fontWeight} ${spec.fontSize}px ${spec.fontFamily}`;
  context.fillStyle = spec.color;
  context.textAlign = spec.textAlign;
  context.textBaseline = spec.textBaseline;
  const x = spec.textAlign === 'left' ? 0 : spec.textAlign === 'right' ? width : width / 2;
  const y = spec.textBaseline === 'top' ? 0 : spec.textBaseline === 'bottom' ? height : height / 2;
  context.fillText(text, x, y, width);
}

function addAlphaIsolatedSweeps(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  node: EvaluatedSceneNode,
  width: number,
  height: number,
) {
  for (const sweep of node.visual.alphaSweeps) {
    const directionProgress = sweep.direction === 'rtl' ? 1 - sweep.progress : sweep.progress;
    const bandWidth = Math.max(1, width * sweep.width);
    const centerX = -bandWidth + (width + bandWidth * 2) * directionProgress;
    context.save();
    // The destination is this node's isolated alpha buffer, never the scene canvas.
    context.globalCompositeOperation = 'source-atop';
    context.globalAlpha = sweep.opacity;
    context.filter = sweep.blur > 0 ? `blur(${sweep.blur}px)` : 'none';
    context.translate(centerX, height / 2);
    context.rotate(sweep.angleDeg * Math.PI / 180);
    const gradient = context.createLinearGradient(-bandWidth / 2, 0, bandWidth / 2, 0);
    gradient.addColorStop(0, 'rgba(255,255,255,0)');
    gradient.addColorStop(0.5, sweep.color);
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(-bandWidth / 2, -height * 2, bandWidth, height * 4);
    context.restore();
  }
}

function strongestGlow(node: EvaluatedSceneNode) {
  return node.visual.glows.reduce<(typeof node.visual.glows)[number] | null>((best, glow) => {
    if (!best || glow.blur * glow.opacity > best.blur * best.opacity) return glow;
    return best;
  }, null);
}

function glowColor(color: string, opacity: number) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  return match
    ? `rgba(${Number.parseInt(match[1]!, 16)},${Number.parseInt(match[2]!, 16)},${Number.parseInt(match[3]!, 16)},${Math.max(0, Math.min(1, opacity))})`
    : color;
}

async function createIsolatedNodeDrawable(
  asset: NonNullable<Awaited<ReturnType<RuntimeSceneAssetStore['resolve']>>>,
  node: EvaluatedSceneNode,
  createCanvas: NonNullable<SceneCompositorOptions['createCanvas']>,
) {
  if (node.visual.alphaSweeps.length === 0 && !node.visual.textReplacement?.renderSpec) return asset.drawable;
  const canvas = createCanvas(Math.max(1, Math.ceil(asset.width)), Math.max(1, Math.ceil(asset.height)));
  const layerContext = canvas?.getContext('2d');
  if (!canvas || !layerContext) return null;
  layerContext.clearRect(0, 0, asset.width, asset.height);
  const replacement = node.visual.textReplacement;
  if (replacement?.renderSpec) drawReplacementText(layerContext, replacement.text, replacement.renderSpec, asset.width, asset.height);
  else drawResolvedAsset(layerContext, asset);
  addAlphaIsolatedSweeps(layerContext, node, asset.width, asset.height);
  return canvas as CanvasImageSource;
}

async function drawRuntimeAsset(
  context: CanvasRenderingContext2D,
  store: RuntimeSceneAssetStore,
  assetId: string,
  node: EvaluatedSceneNode,
  compositor: SceneCompositorOptions,
) {
  const asset = await store.resolve(assetId);
  if (!asset) return false;
  const transform = node.absoluteTransform;
  const anchorX = transform.anchorX * asset.width;
  const anchorY = transform.anchorY * asset.height;
  let drawable: CanvasImageSource = asset.drawable;
  let isolated = false;
  try {
    const candidate = await createIsolatedNodeDrawable(asset, node, compositor.createCanvas ?? defaultCreateCanvas);
    if (candidate) {
      drawable = candidate;
      isolated = candidate !== asset.drawable;
    }
  } catch {
    // Allocation, context, gradient, or text failures must not hide the original layer.
    drawable = asset.drawable;
  }

  context.save();
  context.globalAlpha = transform.opacity;
  context.filter = node.visual.brightness === 1 ? 'none' : `brightness(${node.visual.brightness})`;
  const glow = strongestGlow(node);
  if (glow) {
    context.shadowColor = glowColor(glow.color, glow.opacity);
    context.shadowBlur = glow.blur;
  }
  context.translate(transform.x + anchorX, transform.y + anchorY);
  context.rotate(transform.rotationDeg * Math.PI / 180);
  context.scale(transform.scaleX, transform.scaleY);
  context.translate(-anchorX, -anchorY);
  if (isolated) context.drawImage(drawable, 0, 0, asset.width, asset.height);
  else drawResolvedAsset(context, { ...asset, drawable });
  context.restore();
  return true;
}

function fallbackNode(assetId: string): EvaluatedSceneNode {
  const transform = { x: 0, y: 0, anchorX: 0, anchorY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
  return {
    id: 'scene:fallback', parentId: null, assetId, zIndex: 0, visible: true,
    localTransform: transform, absoluteTransform: { ...transform },
    visual: { brightness: 1, glows: [], alphaSweeps: [], textReplacement: null },
  };
}

/** Shared preview/export path: clears, evaluates, and redraws one absolute scene frame. */
export async function renderSceneFrame(
  context: CanvasRenderingContext2D,
  scene: SceneGraph,
  clips: readonly AnimationClip[],
  timeMs: number,
  store: RuntimeSceneAssetStore,
  width: number,
  height: number,
  registry: ClipEvaluatorRegistry = {},
  backgroundColor: string | null = null,
  compositor: SceneCompositorOptions = {},
) {
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.filter = 'none';
  context.clearRect(0, 0, width, height);
  if (backgroundColor) {
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, width, height);
  }

  const sceneFallbackAssetId = store.getSceneFallbackAssetId();
  if (sceneFallbackAssetId && !compositor.ignoreSceneFallback) {
    await drawRuntimeAsset(context, store, sceneFallbackAssetId, fallbackNode(sceneFallbackAssetId), compositor);
    context.restore();
    return;
  }

  const evaluated = evaluateSceneAtTime(scene, clips, timeMs, registry);
  for (const operation of computeSceneDrawOperations(evaluated)) {
    await drawRuntimeAsset(context, store, operation.node.assetId!, operation.node, compositor);
  }
  context.restore();
}
