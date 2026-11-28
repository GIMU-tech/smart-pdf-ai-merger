import { buildRuntimeScene, runtimeAssetId, type RuntimeSceneElementDescriptor } from '../model/sceneBuilder';
import type { Rect, SceneGraph, SvgSource } from '../model/types';
import { RuntimeSceneAssetStore } from '../render/runtimeSceneAssetStore';
import { relativeSvgMatrix, transformSvgRect } from './svgGeometry';

export interface BuiltSvgScene {
  scene: SceneGraph;
  runtimeAssets: RuntimeSceneAssetStore;
  warnings: string[];
}

function parseSvg(markup: string) {
  const document = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (document.querySelector('parsererror')) throw new Error('정리된 SVG를 장면 구성용으로 해석하지 못했습니다.');
  return document;
}

function clampToSource(bounds: Rect, source: SvgSource): Rect | null {
  const x = Math.max(source.coordinateOrigin.x, bounds.x);
  const y = Math.max(source.coordinateOrigin.y, bounds.y);
  const right = Math.min(source.coordinateOrigin.x + source.width, bounds.x + bounds.width);
  const bottom = Math.min(source.coordinateOrigin.y + source.height, bounds.y + bounds.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function buildSvgElementSnapshotMarkup(markup: string, nodeId: string, bounds: Rect) {
  const document = parseSvg(markup);
  const root = document.documentElement;
  const target = document.querySelector(`[data-gif-node-id="${CSS.escape(nodeId)}"]`);
  if (!target) throw new Error(`SVG 장면 요소를 찾을 수 없습니다: ${nodeId}.`);
  document.querySelectorAll('[data-gif-runtime-leaf="true"]').forEach(element => {
    if (element.getAttribute('data-gif-node-id') !== nodeId) element.setAttribute('visibility', 'hidden');
  });
  root.setAttribute('viewBox', `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);
  root.setAttribute('width', String(bounds.width));
  root.setAttribute('height', String(bounds.height));
  root.setAttribute('preserveAspectRatio', 'none');
  return new XMLSerializer().serializeToString(root);
}

export function buildSvgScene(source: SvgSource): BuiltSvgScene {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${source.width}px;height:${source.height}px;opacity:0;pointer-events:none`;
  host.innerHTML = source.sanitizedMarkup;
  document.body.append(host);
  const runtimeAssets = new RuntimeSceneAssetStore();
  const warnings: string[] = [];
  try {
    const root = host.querySelector('svg') as SVGSVGElement | null;
    if (!root) throw new Error('정리된 SVG의 루트 요소가 없습니다.');
    const rootMatrix = root.getScreenCTM();
    if (!rootMatrix) throw new Error('SVG 루트 변환 정보를 사용할 수 없습니다.');
    const elements = [...root.querySelectorAll('[data-gif-node-id]')] as SVGGraphicsElement[];
    const descriptors: RuntimeSceneElementDescriptor[] = [];
    const renderLeaves = elements.filter(element => !element.querySelector('[data-gif-node-id]'));
    const leafIds = new Set(renderLeaves.map(element => element.getAttribute('data-gif-node-id')!));
    const markedMarkupDocument = parseSvg(source.sanitizedMarkup);
    markedMarkupDocument.querySelectorAll('[data-gif-node-id]').forEach(element => {
      if (leafIds.has(element.getAttribute('data-gif-node-id') ?? '')) element.setAttribute('data-gif-runtime-leaf', 'true');
    });
    const markedMarkup = new XMLSerializer().serializeToString(markedMarkupDocument.documentElement);
    const boundsById = new Map<string, Rect>();

    elements.forEach((element, index) => {
      const id = element.getAttribute('data-gif-node-id')!;
      const matrix = element.getScreenCTM();
      let bounds: Rect | null = null;
      try {
        const relative = matrix ? relativeSvgMatrix(matrix, rootMatrix) : null;
        if (relative) {
          const measured = transformSvgRect(element.getBBox(), relative);
          if (measured.width > 0 && measured.height > 0) bounds = clampToSource(measured, source);
        }
      } catch {
        warnings.push(`${id}: SVG 영역을 측정하지 못했습니다.`);
      }
      if (bounds) boundsById.set(id, bounds);
      const parent = element.parentElement?.closest('[data-gif-node-id]');
      const style = getComputedStyle(element);
      const isText = element.localName === 'text' || element.localName === 'tspan';
      const textContent = isText ? element.textContent?.replace(/\s+/g, ' ').trim() ?? '' : '';
      const textAlign = style.textAnchor === 'end' ? 'right' : style.textAnchor === 'middle' ? 'center' : 'left';
      const fontStyle = style.fontStyle === 'italic' || style.fontStyle === 'oblique' ? style.fontStyle : 'normal';
      descriptors.push({
        id,
        parentId: parent?.getAttribute('data-gif-node-id') ?? null,
        label: element.getAttribute('data-gif-node-label') ?? element.localName,
        bounds,
        visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0,
        zIndex: index,
        hasAsset: leafIds.has(id) && bounds !== null,
        fallback: false,
        text: textContent ? {
          content: textContent,
          renderSpec: {
            fontFamily: style.fontFamily || 'sans-serif',
            fontSize: Math.max(1, Number.parseFloat(style.fontSize) || 16),
            fontWeight: style.fontWeight || '400',
            fontStyle,
            color: style.fill || style.color || '#000000',
            textAlign,
            textBaseline: 'alphabetic',
          },
        } : undefined,
      });
    });
    const scene = buildRuntimeScene('svg', descriptors);
    const fullBlob = new Blob([source.sanitizedMarkup], { type: 'image/svg+xml' });
    const fullAssetId = 'asset:svg-composite-fallback';
    scene.assets.push({
      id: fullAssetId,
      source: {
        kind: 'runtime', format: 'svg', role: 'composite',
        bounds: { x: source.coordinateOrigin.x, y: source.coordinateOrigin.y, width: source.width, height: source.height },
        label: 'SVG 래스터 폴백', fallback: true,
      },
    });
    runtimeAssets.registerBlob(fullAssetId, fullBlob, source.width, source.height);

    for (const element of renderLeaves) {
      const id = element.getAttribute('data-gif-node-id')!;
      const bounds = boundsById.get(id);
      if (!bounds) continue;
      const cropAssetId = `asset:${id}:crop-fallback`;
      runtimeAssets.registerBlob(cropAssetId, fullBlob, bounds.width, bounds.height, {
        sourceRect: {
          x: bounds.x - source.coordinateOrigin.x,
          y: bounds.y - source.coordinateOrigin.y,
          width: bounds.width,
          height: bounds.height,
        },
      });
      try {
        const snapshot = buildSvgElementSnapshotMarkup(markedMarkup, id, bounds);
        runtimeAssets.registerBlob(runtimeAssetId(id), new Blob([snapshot], { type: 'image/svg+xml' }), bounds.width, bounds.height, {
          fallbackAssetId: cropAssetId,
        });
      } catch {
        runtimeAssets.register(runtimeAssetId(id), {
          blob: fullBlob,
          width: bounds.width,
          height: bounds.height,
          sourceRect: {
            x: bounds.x - source.coordinateOrigin.x,
            y: bounds.y - source.coordinateOrigin.y,
            width: bounds.width,
            height: bounds.height,
          },
        });
        const asset = scene.assets.find(candidate => candidate.id === runtimeAssetId(id));
        if (asset?.source.kind === 'runtime') asset.source.fallback = true;
        warnings.push(`${id}: 개별 SVG 스냅샷 생성에 실패하여 원본 래스터 영역 crop을 사용합니다.`);
      }
    }
    return { scene, runtimeAssets, warnings };
  } catch (error) {
    runtimeAssets.clear();
    const fallbackId = 'asset:svg-composite-fallback';
    const scene: SceneGraph = {
      assets: [{
        id: fallbackId,
        source: {
          kind: 'runtime', format: 'svg', role: 'composite',
          bounds: { x: source.coordinateOrigin.x, y: source.coordinateOrigin.y, width: source.width, height: source.height },
          label: 'SVG 래스터 폴백', fallback: true,
        },
      }],
      nodes: [],
    };
    runtimeAssets.registerBlob(fallbackId, new Blob([source.sanitizedMarkup], { type: 'image/svg+xml' }), source.width, source.height);
    runtimeAssets.setSceneFallback(fallbackId);
    return { scene, runtimeAssets, warnings: [`SVG 요소 장면 폴백: ${error instanceof Error ? error.message : String(error)}`] };
  } finally {
    host.remove();
  }
}
