export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GifPresetId =
  | 'marker-sweep'
  | 'spotlight'
  | 'border-pulse'
  | 'fade-pulse'
  | 'light-sweep'
  | 'click-pointer'
  | 'pop-zoom';

export type LayerEffectId =
  | 'text-flash'
  | 'layer-light-sweep'
  | 'count-up'
  | 'pop-bounce'
  | 'slide-in'
  | 'fade-in'
  | 'shake'
  | 'glow-pulse';

export type GifEffectId = GifPresetId | LayerEffectId;

export type PresetDirection = 'ltr' | 'rtl';
export type PresetTarget = 'object' | 'region';
export type PresetSourceFormat = 'png' | 'svg' | 'psd' | 'pdf' | 'ai' | 'eps' | 'html';

export interface PresetParams {
  intensity: number;
  accentColor: string;
  direction: PresetDirection;
}

export type PresetOverlay =
  | {
      kind: 'marker-sweep';
      clipRect: Rect;
      markerRect: Rect;
      opacity: number;
      color: string;
    }
  | {
      kind: 'spotlight';
      focusRect: Rect;
      dimOpacity: number;
      haloOpacity: number;
      haloWidth: number;
      haloInset: number;
      color: string;
    }
  | {
      kind: 'border-pulse';
      borderRect: Rect;
      opacity: number;
      lineWidth: number;
      color: string;
    }
  | {
      kind: 'fade-pulse';
      targetRect: Rect;
      opacity: number;
      color: string;
    }
  | {
      kind: 'light-sweep';
      clipRect: Rect;
      sweepRect: Rect;
      opacity: number;
      blur: number;
      direction: PresetDirection;
      color: string;
    }
  | {
      kind: 'click-pointer';
      x: number;
      y: number;
      size: number;
      opacity: number;
      flipX: boolean;
      clickX: number;
      clickY: number;
      ringRadius: number;
      ringOpacity: number;
      color: string;
    }
  | {
      kind: 'pop-zoom';
      sourceRect: Rect;
      destinationRect: Rect;
      scale: number;
      opacity: number;
      borderWidth: number;
      shadowBlur: number;
      color: string;
    };

export interface FrameState {
  progress: number;
  overlay: PresetOverlay;
}

export interface PresetDefinition {
  id: GifPresetId;
  label: string;
  description: string;
  supportedTargets: PresetTarget[];
  defaultDurationMs: number;
  defaultParams: PresetParams;
}

export interface PresetTargetContext {
  selectionKind: PresetTarget | null;
  sourceFormat: PresetSourceFormat | null;
}

interface BaseImageSource {
  id: string;
  name: string;
  size: number;
  width: number;
  height: number;
  coordinateOrigin: { x: number; y: number };
}

export interface PngSource extends BaseImageSource {
  kind: 'png';
}

export interface SvgSource extends BaseImageSource {
  kind: 'svg';
  sanitizedMarkup: string;
  objectCount: number;
  securityReport: string[];
}

export interface HtmlSource extends BaseImageSource {
  kind: 'html';
  sanitizedSrcdoc: string;
  objectCount: number;
  securityReport: string[];
}

export type PsdLayerType = 'group' | 'text' | 'smart-object' | 'adjustment' | 'shape' | 'pixel' | 'empty';

export interface PsdLayerNode {
  id: string;
  name: string;
  depth: number;
  visible: boolean;
  type: PsdLayerType;
  bounds: Rect | null;
  hasText: boolean;
  selectable: boolean;
  children: PsdLayerNode[];
}

export interface PsdSource extends BaseImageSource {
  kind: 'psd';
  layerTree: PsdLayerNode[];
  layerCount: number;
  selectableLayerCount: number;
  warnings: string[];
}

export interface PdfSource extends BaseImageSource {
  kind: 'pdf';
  pageCount: number;
  currentPage: number;
  pageWidth: number;
  pageHeight: number;
  renderScale: number;
}

export type GifImageSource = PngSource | SvgSource | PsdSource | PdfSource | HtmlSource;

export type GifSelection =
  | { kind: 'region'; rect: Rect }
  | {
      kind: 'object';
      rect: Rect;
      objectId: string;
      objectType: string;
      label: string;
    };

export function selectionRect(selection: GifSelection | null) {
  return selection?.rect ?? null;
}

export function selectionRectForCanvas(selection: GifSelection | null, source: GifImageSource): Rect | null {
  if (!selection) return null;
  return {
    x: selection.rect.x - source.coordinateOrigin.x,
    y: selection.rect.y - source.coordinateOrigin.y,
    width: selection.rect.width,
    height: selection.rect.height,
  };
}

export interface GifStudioState {
  status: 'idle' | 'importing' | 'ready';
  source: GifImageSource | null;
  selection: GifSelection | null;
  project: GifStudioProjectFileV2 | null;
  error: string | null;
}

export interface GifEditSnapshot {
  selection: GifSelection | null;
  presetId: GifPresetId;
  durationMs: number;
  intensity: number;
  accentColor: string;
  direction: PresetDirection;
  loopCount: number;
}

export interface GifSourceFingerprint {
  kind: GifImageSource['kind'];
  name: string;
  size: number;
  width: number;
  height: number;
  page?: number;
}

export interface SceneTransform {
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  opacity: number;
}

export type RuntimeTextAlign = 'left' | 'center' | 'right';
export type RuntimeTextBaseline = 'top' | 'middle' | 'alphabetic' | 'bottom';

export interface RuntimeTextRenderSpec {
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: 'normal' | 'italic' | 'oblique';
  color: string;
  textAlign: RuntimeTextAlign;
  textBaseline: RuntimeTextBaseline;
}

export interface RuntimeTextMetadata {
  content: string;
  renderSpec: RuntimeTextRenderSpec | null;
}

export type SceneAssetSource =
  | { kind: 'source' }
  | { kind: 'selection'; selection: GifSelection }
  | {
      kind: 'runtime';
      format: 'psd' | 'svg' | 'html';
      role: 'layer' | 'element' | 'composite' | 'crop';
      bounds: Rect;
      label: string | null;
      fallback: boolean;
      text?: RuntimeTextMetadata;
    };

export interface SceneAsset {
  id: string;
  source: SceneAssetSource;
}

export interface SceneNode {
  id: string;
  parentId: string | null;
  assetId: string | null;
  zIndex: number;
  visible: boolean;
  transform: SceneTransform;
}

export interface SceneGraph {
  assets: SceneAsset[];
  nodes: SceneNode[];
}

export type AnimationEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

export type EffectParamPrimitive = string | number | boolean | null;
export type EffectParamValue = EffectParamPrimitive | EffectParamValue[] | { [key: string]: EffectParamValue };
export interface EffectParams {
  [key: string]: EffectParamValue;
}

export interface AnimationClip {
  id: string;
  targetNodeIds: string[];
  presetId: GifEffectId;
  startMs: number;
  durationMs: number;
  easing: AnimationEasing;
  params: EffectParams;
}

export interface GifPlaybackSettings {
  durationMs: number;
  currentTimeMs: number;
  loop: boolean;
  playbackRate: number;
}

export interface GifExportSettings {
  width: number;
  height: number;
  frameRate: number;
  loopCount: number;
  backgroundColor: string | null;
  colors: number;
  dither: 'none' | 'sierra2_4a' | 'floyd_steinberg';
  quality: number;
  effort: number;
  qualityPreset: 'high' | 'balanced' | 'light' | 'custom';
}

export type GifEditorMode = 'layers' | 'regions';

export interface GifEditorSelection {
  mode: GifEditorMode;
  selectedNodeIds: string[];
  selectedClipId: string | null;
}

export interface GifStudioProjectFileV1 {
  schemaVersion: 1;
  source: GifSourceFingerprint;
  snapshot: GifEditSnapshot;
}

export interface GifStudioProjectFileV2 {
  schemaVersion: 2;
  source: GifSourceFingerprint;
  scene: SceneGraph;
  clips: AnimationClip[];
  playback: GifPlaybackSettings;
  export: GifExportSettings;
  editor: GifEditorSelection;
  /** Compatibility view used by the current single-selection UI. */
  snapshot: GifEditSnapshot;
}

export type GifStudioProjectFile = GifStudioProjectFileV2;
