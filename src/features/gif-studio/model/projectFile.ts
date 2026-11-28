import { getPresetAvailability, GIF_PRESET_DEFINITIONS } from './presets';
import { isLayerEffectId, normalizeCountUpParams } from './layerEffects';
import type {
  AnimationClip,
  AnimationEasing,
  EffectParams,
  EffectParamValue,
  GifEditSnapshot,
  GifExportSettings,
  GifEditorSelection,
  GifImageSource,
  GifPlaybackSettings,
  GifSelection,
  GifSourceFingerprint,
  GifStudioProjectFileV1,
  GifStudioProjectFileV2,
  PresetParams,
  PresetSourceFormat,
  Rect,
  SceneAsset,
  SceneGraph,
  SceneNode,
  SceneTransform,
  RuntimeTextMetadata,
} from './types';

export const GIF_STUDIO_PROJECT_MAX_BYTES = 256 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseId(value: unknown, label: string) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) {
    throw new Error(`${label} 값은 비어 있지 않은 문자열이어야 합니다.`);
  }
  return value;
}

function sourceFormat(source: GifImageSource): PresetSourceFormat {
  if (/\.ai$/i.test(source.name)) return 'ai';
  if (/\.eps$/i.test(source.name)) return 'eps';
  return source.kind;
}

export function createSourceFingerprint(source: GifImageSource): GifSourceFingerprint {
  const fingerprint: GifSourceFingerprint = {
    kind: source.kind,
    name: source.name,
    size: source.size,
    width: source.width,
    height: source.height,
  };
  if (source.kind === 'pdf') fingerprint.page = source.currentPage;
  return fingerprint;
}

function parseRect(value: unknown, source: GifImageSource): Rect {
  if (!isRecord(value) || !hasExactKeys(value, ['x', 'y', 'width', 'height'])) {
    throw new Error('selection.rect 키가 올바르지 않습니다.');
  }
  const { x, y, width, height } = value;
  if (![x, y, width, height].every(isFiniteNumber) || (width as number) <= 0 || (height as number) <= 0) {
    throw new Error('selection.rect 값이 올바르지 않습니다.');
  }
  const origin = source.coordinateOrigin;
  const right = (x as number) + (width as number);
  const bottom = (y as number) + (height as number);
  if (
    (x as number) < origin.x
    || (y as number) < origin.y
    || right > origin.x + source.width
    || bottom > origin.y + source.height
  ) {
    throw new Error('selection.rect가 현재 원본 경계를 벗어났습니다.');
  }
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

function parseSelection(value: unknown, source: GifImageSource): GifSelection | null {
  if (value === null) return null;
  if (!isRecord(value) || (value.kind !== 'region' && value.kind !== 'object')) {
    throw new Error('selection 형식이 올바르지 않습니다.');
  }
  if (value.kind === 'region') {
    if (!hasExactKeys(value, ['kind', 'rect'])) throw new Error('region selection 키가 올바르지 않습니다.');
    return { kind: 'region', rect: parseRect(value.rect, source) };
  }
  if (!hasExactKeys(value, ['kind', 'rect', 'objectId', 'objectType', 'label'])) {
    throw new Error('object selection 키가 올바르지 않습니다.');
  }
  return {
    kind: 'object',
    rect: parseRect(value.rect, source),
    objectId: parseId(value.objectId, 'selection.objectId'),
    objectType: parseId(value.objectType, 'selection.objectType'),
    label: parseId(value.label, 'selection.label'),
  };
}

function assertFingerprint(value: unknown, source: GifImageSource): GifSourceFingerprint {
  if (!isRecord(value)) throw new Error('source fingerprint 형식이 올바르지 않습니다.');
  const expected = createSourceFingerprint(source);
  const keys = source.kind === 'pdf'
    ? ['kind', 'name', 'size', 'width', 'height', 'page']
    : ['kind', 'name', 'size', 'width', 'height'];
  if (!hasExactKeys(value, keys)) throw new Error('source fingerprint 키가 올바르지 않습니다.');
  for (const key of keys) {
    if (value[key] !== expected[key as keyof GifSourceFingerprint]) {
      throw new Error('현재 원본과 프로젝트의 source fingerprint가 일치하지 않습니다.');
    }
  }
  return expected;
}

function parseParams(value: unknown): PresetParams {
  if (!isRecord(value) || !hasExactKeys(value, ['intensity', 'accentColor', 'direction'])) {
    throw new Error('clip params 형식이 올바르지 않습니다.');
  }
  if (!isFiniteNumber(value.intensity) || value.intensity < 0 || value.intensity > 1) {
    throw new Error('intensity 값이 올바르지 않습니다.');
  }
  if (typeof value.accentColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.accentColor)) {
    throw new Error('accentColor 값이 올바르지 않습니다.');
  }
  if (value.direction !== 'ltr' && value.direction !== 'rtl') throw new Error('direction 값이 올바르지 않습니다.');
  return { intensity: value.intensity, accentColor: value.accentColor, direction: value.direction };
}

const EFFECT_PARAMS_MAX_DEPTH = 6;
const EFFECT_PARAMS_MAX_KEYS = 256;
const EFFECT_PARAMS_MAX_ARRAY_LENGTH = 128;
const EFFECT_PARAMS_MAX_STRING_LENGTH = 4096;
const EFFECT_PARAMS_MAX_KEY_LENGTH = 128;

function parseEffectParams(value: unknown): EffectParams {
  if (!isRecord(value)) throw new Error('효과 params는 객체여야 합니다.');
  const budget = { keys: 0 };

  const parseValue = (candidate: unknown, depth: number): EffectParamValue => {
    if (depth > EFFECT_PARAMS_MAX_DEPTH) throw new Error('효과 params의 중첩 깊이가 제한을 초과했습니다.');
    if (candidate === null) return null;
    if (typeof candidate === 'boolean') return candidate;
    if (typeof candidate === 'number') {
      if (!Number.isFinite(candidate)) throw new Error('효과 params의 숫자는 유한한 값이어야 합니다.');
      return candidate;
    }
    if (typeof candidate === 'string') {
      if (candidate.length > EFFECT_PARAMS_MAX_STRING_LENGTH) throw new Error('효과 params의 문자열이 너무 깁니다.');
      return candidate;
    }
    if (Array.isArray(candidate)) {
      if (candidate.length > EFFECT_PARAMS_MAX_ARRAY_LENGTH) throw new Error('효과 params의 배열이 너무 깁니다.');
      return candidate.map(item => parseValue(item, depth + 1));
    }
    if (!isRecord(candidate)) throw new Error('효과 params에 JSON으로 저장할 수 없는 값이 있습니다.');
    const entries = Object.entries(candidate);
    budget.keys += entries.length;
    if (budget.keys > EFFECT_PARAMS_MAX_KEYS) throw new Error('효과 params의 키 개수가 제한을 초과했습니다.');
    const parsed: { [key: string]: EffectParamValue } = {};
    for (const [key, child] of entries) {
      if (key.length === 0 || key.length > EFFECT_PARAMS_MAX_KEY_LENGTH) throw new Error('효과 params의 키 길이가 올바르지 않습니다.');
      parsed[key] = parseValue(child, depth + 1);
    }
    return parsed;
  };

  const parsed = parseValue(value, 0) as EffectParams;
  if ('intensity' in parsed && (typeof parsed.intensity !== 'number' || parsed.intensity < 0 || parsed.intensity > 1)) {
    throw new Error('intensity 값이 올바르지 않습니다.');
  }
  if ('accentColor' in parsed && (typeof parsed.accentColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(parsed.accentColor))) {
    throw new Error('accentColor 값이 올바르지 않습니다.');
  }
  return parsed;
}

function parseRuntimeTextMetadata(value: unknown): RuntimeTextMetadata {
  if (!isRecord(value) || !hasExactKeys(value, ['content', 'renderSpec'])) throw new Error('runtime text metadata 형식이 올바르지 않습니다.');
  if (typeof value.content !== 'string' || value.content.length > 4096) throw new Error('runtime text content 값이 올바르지 않습니다.');
  if (value.renderSpec === null) return { content: value.content, renderSpec: null };
  const spec = value.renderSpec;
  const keys = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'color', 'textAlign', 'textBaseline'];
  if (!isRecord(spec) || !hasExactKeys(spec, keys)) throw new Error('runtime text renderSpec 형식이 올바르지 않습니다.');
  if (typeof spec.fontFamily !== 'string' || spec.fontFamily.length === 0 || spec.fontFamily.length > 128) throw new Error('runtime text fontFamily 값이 올바르지 않습니다.');
  if (!isFiniteNumber(spec.fontSize) || spec.fontSize < 1 || spec.fontSize > 2048) throw new Error('runtime text fontSize 값이 올바르지 않습니다.');
  if (typeof spec.fontWeight !== 'string' || spec.fontWeight.length === 0 || spec.fontWeight.length > 128) throw new Error('runtime text fontWeight 값이 올바르지 않습니다.');
  if (spec.fontStyle !== 'normal' && spec.fontStyle !== 'italic' && spec.fontStyle !== 'oblique') throw new Error('runtime text fontStyle 값이 올바르지 않습니다.');
  if (typeof spec.color !== 'string' || spec.color.length === 0 || spec.color.length > 128) throw new Error('runtime text color 값이 올바르지 않습니다.');
  if (spec.textAlign !== 'left' && spec.textAlign !== 'center' && spec.textAlign !== 'right') throw new Error('runtime text textAlign 값이 올바르지 않습니다.');
  if (spec.textBaseline !== 'top' && spec.textBaseline !== 'middle' && spec.textBaseline !== 'alphabetic' && spec.textBaseline !== 'bottom') throw new Error('runtime text textBaseline 값이 올바르지 않습니다.');
  return {
    content: value.content,
    renderSpec: {
      fontFamily: spec.fontFamily,
      fontSize: spec.fontSize,
      fontWeight: spec.fontWeight,
      fontStyle: spec.fontStyle,
      color: spec.color,
      textAlign: spec.textAlign,
      textBaseline: spec.textBaseline,
    },
  };
}

function parseSnapshot(value: unknown, source: GifImageSource): GifEditSnapshot {
  const keys = ['selection', 'presetId', 'durationMs', 'intensity', 'accentColor', 'direction', 'loopCount'];
  if (!isRecord(value) || !hasExactKeys(value, keys)) throw new Error('snapshot 키가 올바르지 않습니다.');
  const preset = GIF_PRESET_DEFINITIONS.find(candidate => candidate.id === value.presetId);
  if (!preset) throw new Error('지원하지 않는 presetId입니다.');
  if (!Number.isInteger(value.durationMs) || (value.durationMs as number) < 600 || (value.durationMs as number) > 4000) {
    throw new Error('durationMs 값이 올바르지 않습니다.');
  }
  if (!Number.isInteger(value.loopCount) || (value.loopCount as number) < 0 || (value.loopCount as number) > 3) {
    throw new Error('loopCount 값이 올바르지 않습니다.');
  }
  const params = parseParams({ intensity: value.intensity, accentColor: value.accentColor, direction: value.direction });
  const selection = parseSelection(value.selection, source);
  if (selection && !getPresetAvailability(preset.id, { selectionKind: selection.kind, sourceFormat: sourceFormat(source) }).supported) {
    throw new Error('현재 원본과 selection에서 지원하지 않는 presetId입니다.');
  }
  return {
    selection,
    presetId: preset.id,
    durationMs: value.durationMs as number,
    intensity: params.intensity,
    accentColor: params.accentColor,
    direction: params.direction,
    loopCount: value.loopCount as number,
  };
}

function parseTransform(value: unknown): SceneTransform {
  const keys = ['x', 'y', 'anchorX', 'anchorY', 'scaleX', 'scaleY', 'rotationDeg', 'opacity'];
  if (!isRecord(value) || !hasExactKeys(value, keys) || !keys.every(key => isFiniteNumber(value[key]))) {
    throw new Error('노드 transform 형식이 올바르지 않습니다.');
  }
  if ((value.scaleX as number) <= 0 || (value.scaleY as number) <= 0) throw new Error('노드 scale은 양수여야 합니다.');
  if ((value.anchorX as number) < 0 || (value.anchorX as number) > 1 || (value.anchorY as number) < 0 || (value.anchorY as number) > 1) {
    throw new Error('노드 anchor 값은 0 이상 1 이하여야 합니다.');
  }
  if ((value.opacity as number) < 0 || (value.opacity as number) > 1) throw new Error('노드 opacity 값이 올바르지 않습니다.');
  return {
    x: value.x as number,
    y: value.y as number,
    anchorX: value.anchorX as number,
    anchorY: value.anchorY as number,
    scaleX: value.scaleX as number,
    scaleY: value.scaleY as number,
    rotationDeg: value.rotationDeg as number,
    opacity: value.opacity as number,
  };
}

function parseScene(value: unknown, source: GifImageSource): SceneGraph {
  if (!isRecord(value) || !hasExactKeys(value, ['assets', 'nodes']) || !Array.isArray(value.assets) || !Array.isArray(value.nodes)) {
    throw new Error('scene 형식이 올바르지 않습니다.');
  }
  if (value.assets.length > 10_000 || value.nodes.length > 10_000) throw new Error('scene 크기가 제한을 초과했습니다.');
  const assets: SceneAsset[] = value.assets.map((candidate, index) => {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ['id', 'source']) || !isRecord(candidate.source)) {
      throw new Error(`scene.assets[${index}] 형식이 올바르지 않습니다.`);
    }
    const id = parseId(candidate.id, `scene.assets[${index}].id`);
    if (candidate.source.kind === 'source' && hasExactKeys(candidate.source, ['kind'])) {
      return { id, source: { kind: 'source' } };
    }
    if (candidate.source.kind === 'selection' && hasExactKeys(candidate.source, ['kind', 'selection'])) {
      const selection = parseSelection(candidate.source.selection, source);
      if (!selection) throw new Error(`scene.assets[${index}] selection은 null일 수 없습니다.`);
      return { id, source: { kind: 'selection', selection } };
    }
    if (candidate.source.kind === 'runtime'
      && (hasExactKeys(candidate.source, ['kind', 'format', 'role', 'bounds', 'label', 'fallback'])
        || hasExactKeys(candidate.source, ['kind', 'format', 'role', 'bounds', 'label', 'fallback', 'text']))) {
      const formats = ['psd', 'svg', 'html'];
      const roles = ['layer', 'element', 'composite', 'crop'];
      if (!formats.includes(candidate.source.format as string) || !roles.includes(candidate.source.role as string)) {
        throw new Error(`scene.assets[${index}].source runtime metadata is invalid.`);
      }
      if (candidate.source.label !== null && typeof candidate.source.label !== 'string') {
        throw new Error(`scene.assets[${index}].source label is invalid.`);
      }
      if (typeof candidate.source.fallback !== 'boolean') {
        throw new Error(`scene.assets[${index}].source fallback is invalid.`);
      }
      const text = 'text' in candidate.source ? parseRuntimeTextMetadata(candidate.source.text) : undefined;
      return {
        id,
        source: {
          kind: 'runtime',
          format: candidate.source.format as 'psd' | 'svg' | 'html',
          role: candidate.source.role as 'layer' | 'element' | 'composite' | 'crop',
          bounds: parseRect(candidate.source.bounds, source),
          label: candidate.source.label as string | null,
          fallback: candidate.source.fallback,
          ...(text ? { text } : {}),
        },
      };
    }
    throw new Error(`scene.assets[${index}].source 형식이 올바르지 않습니다.`);
  });
  const assetIds = new Set(assets.map(asset => asset.id));
  if (assetIds.size !== assets.length) throw new Error('scene asset id는 중복될 수 없습니다.');

  const nodes: SceneNode[] = value.nodes.map((candidate, index) => {
    const keys = ['id', 'parentId', 'assetId', 'zIndex', 'visible', 'transform'];
    if (!isRecord(candidate) || !hasExactKeys(candidate, keys)) throw new Error(`scene.nodes[${index}] 형식이 올바르지 않습니다.`);
    const id = parseId(candidate.id, `scene.nodes[${index}].id`);
    const parentId = candidate.parentId === null ? null : parseId(candidate.parentId, `scene.nodes[${index}].parentId`);
    const assetId = candidate.assetId === null ? null : parseId(candidate.assetId, `scene.nodes[${index}].assetId`);
    if (!Number.isInteger(candidate.zIndex) || Math.abs(candidate.zIndex as number) > 1_000_000) throw new Error('노드 zIndex 값이 올바르지 않습니다.');
    if (typeof candidate.visible !== 'boolean') throw new Error('노드 visible 값이 올바르지 않습니다.');
    if (assetId !== null && !assetIds.has(assetId)) throw new Error(`노드가 참조하는 asset을 찾을 수 없습니다: ${assetId}.`);
    return { id, parentId, assetId, zIndex: candidate.zIndex as number, visible: candidate.visible, transform: parseTransform(candidate.transform) };
  });
  const nodeIds = new Set(nodes.map(node => node.id));
  if (nodeIds.size !== nodes.length) throw new Error('scene node id는 중복될 수 없습니다.');
  for (const node of nodes) {
    if (node.parentId === node.id) throw new Error('노드는 자기 자신을 부모로 참조할 수 없습니다.');
    if (node.parentId !== null && !nodeIds.has(node.parentId)) throw new Error(`노드의 부모를 찾을 수 없습니다: ${node.parentId}.`);
    const visited = new Set<string>([node.id]);
    let parentId = node.parentId;
    while (parentId !== null) {
      if (visited.has(parentId)) throw new Error('scene node 계층에 순환 참조가 있습니다.');
      visited.add(parentId);
      parentId = nodes.find(candidate => candidate.id === parentId)?.parentId ?? null;
    }
  }
  return { assets, nodes };
}

function parsePlayback(value: unknown): GifPlaybackSettings {
  const keys = ['durationMs', 'currentTimeMs', 'loop', 'playbackRate'];
  if (!isRecord(value) || !hasExactKeys(value, keys)) throw new Error('playback 형식이 올바르지 않습니다.');
  if (!Number.isInteger(value.durationMs) || (value.durationMs as number) < 1 || (value.durationMs as number) > 600_000) {
    throw new Error('playback.durationMs 값이 올바르지 않습니다.');
  }
  if (!isFiniteNumber(value.currentTimeMs) || value.currentTimeMs < 0 || value.currentTimeMs > (value.durationMs as number)) {
    throw new Error('playback.currentTimeMs 값이 올바르지 않습니다.');
  }
  if (typeof value.loop !== 'boolean') throw new Error('playback.loop 값이 올바르지 않습니다.');
  if (!isFiniteNumber(value.playbackRate) || value.playbackRate < 0.1 || value.playbackRate > 4) {
    throw new Error('playback.playbackRate 값이 올바르지 않습니다.');
  }
  return {
    durationMs: value.durationMs as number,
    currentTimeMs: value.currentTimeMs,
    loop: value.loop,
    playbackRate: value.playbackRate,
  };
}

function parseExport(value: unknown): GifExportSettings {
  const legacyKeys = ['width', 'height', 'frameRate', 'loopCount', 'backgroundColor'];
  const keys = [...legacyKeys, 'colors', 'dither', 'quality', 'effort', 'qualityPreset'];
  if (!isRecord(value) || (!hasExactKeys(value, keys) && !hasExactKeys(value, legacyKeys))) throw new Error('export 설정 형식이 올바르지 않습니다.');
  if (!Number.isInteger(value.width) || (value.width as number) < 1 || (value.width as number) > 16_384) throw new Error('export.width 값이 올바르지 않습니다.');
  if (!Number.isInteger(value.height) || (value.height as number) < 1 || (value.height as number) > 16_384) throw new Error('export.height 값이 올바르지 않습니다.');
  if (!Number.isInteger(value.frameRate) || (value.frameRate as number) < 1 || (value.frameRate as number) > 120) throw new Error('export.frameRate 값이 올바르지 않습니다.');
  if (!Number.isInteger(value.loopCount) || (value.loopCount as number) < 0 || (value.loopCount as number) > 1_000) throw new Error('export.loopCount 값이 올바르지 않습니다.');
  if (value.backgroundColor !== null && (typeof value.backgroundColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.backgroundColor))) {
    throw new Error('export.backgroundColor 값이 올바르지 않습니다.');
  }
  const colors = 'colors' in value ? value.colors : 128;
  const dither = 'dither' in value ? value.dither : 'sierra2_4a';
  const quality = 'quality' in value ? value.quality : 80;
  const effort = 'effort' in value ? value.effort : 7;
  const qualityPreset = 'qualityPreset' in value ? value.qualityPreset : 'balanced';
  if (!Number.isInteger(colors) || (colors as number) < 2 || (colors as number) > 256) throw new Error('export.colors 값이 올바르지 않습니다.');
  if (!['none', 'sierra2_4a', 'floyd_steinberg'].includes(String(dither))) throw new Error('export.dither 값이 올바르지 않습니다.');
  if (!Number.isInteger(quality) || (quality as number) < 1 || (quality as number) > 100) throw new Error('export.quality 값이 올바르지 않습니다.');
  if (!Number.isInteger(effort) || (effort as number) < 1 || (effort as number) > 10) throw new Error('export.effort 값이 올바르지 않습니다.');
  if (!['high', 'balanced', 'light', 'custom'].includes(String(qualityPreset))) throw new Error('export.qualityPreset 값이 올바르지 않습니다.');
  return {
    width: value.width as number,
    height: value.height as number,
    frameRate: value.frameRate as number,
    loopCount: value.loopCount as number,
    backgroundColor: value.backgroundColor as string | null,
    colors: colors as number,
    dither: dither as GifExportSettings['dither'],
    quality: quality as number,
    effort: effort as number,
    qualityPreset: qualityPreset as GifExportSettings['qualityPreset'],
  };
}

function parseEditor(value: unknown, scene: SceneGraph, clips: readonly AnimationClip[]): GifEditorSelection {
  if (!isRecord(value) || !hasExactKeys(value, ['mode', 'selectedNodeIds', 'selectedClipId'])) {
    throw new Error('editor 선택 형식이 올바르지 않습니다.');
  }
  if (value.mode !== 'layers' && value.mode !== 'regions') throw new Error('editor mode 값이 올바르지 않습니다.');
  if (!Array.isArray(value.selectedNodeIds)) throw new Error('editor selectedNodeIds 값이 올바르지 않습니다.');
  const nodeIds = new Set(scene.nodes.map(node => node.id));
  const selectedNodeIds = value.selectedNodeIds.map((id, index) => parseId(id, `editor.selectedNodeIds[${index}]`));
  if (new Set(selectedNodeIds).size !== selectedNodeIds.length || selectedNodeIds.some(id => !nodeIds.has(id))) {
    throw new Error('editor selectedNodeIds에 유효하지 않은 노드가 있습니다.');
  }
  const selectedClipId = value.selectedClipId === null ? null : parseId(value.selectedClipId, 'editor.selectedClipId');
  if (selectedClipId !== null && !clips.some(clip => clip.id === selectedClipId)) {
    throw new Error('editor selectedClipId에 유효하지 않은 클립이 있습니다.');
  }
  return { mode: value.mode, selectedNodeIds, selectedClipId };
}

function parseClips(value: unknown, scene: SceneGraph, playback: GifPlaybackSettings): AnimationClip[] {
  if (!Array.isArray(value) || value.length > 10_000) throw new Error('clips 형식이 올바르지 않습니다.');
  const nodeIds = new Set(scene.nodes.map(node => node.id));
  const easings: AnimationEasing[] = ['linear', 'ease-in', 'ease-out', 'ease-in-out'];
  const clips = value.map((candidate, index): AnimationClip => {
    const keys = ['id', 'targetNodeIds', 'presetId', 'startMs', 'durationMs', 'easing', 'params'];
    if (!isRecord(candidate) || !hasExactKeys(candidate, keys)) throw new Error(`clips[${index}] 형식이 올바르지 않습니다.`);
    const id = parseId(candidate.id, `clips[${index}].id`);
    if (!Array.isArray(candidate.targetNodeIds) || candidate.targetNodeIds.length === 0) throw new Error('clip targetNodeIds는 비어 있을 수 없습니다.');
    const targetNodeIds = candidate.targetNodeIds.map((target, targetIndex) => parseId(target, `clips[${index}].targetNodeIds[${targetIndex}]`));
    if (new Set(targetNodeIds).size !== targetNodeIds.length) throw new Error('clip targetNodeIds는 중복될 수 없습니다.');
    if (targetNodeIds.some(target => !nodeIds.has(target))) throw new Error('clip이 참조하는 target node가 존재하지 않습니다.');
    const effectId = GIF_PRESET_DEFINITIONS.some(definition => definition.id === candidate.presetId)
      ? candidate.presetId as AnimationClip['presetId']
      : isLayerEffectId(candidate.presetId) ? candidate.presetId : null;
    if (!effectId) throw new Error('지원하지 않는 clip presetId입니다.');
    if (!Number.isInteger(candidate.startMs) || (candidate.startMs as number) < 0) throw new Error('clip startMs 값이 올바르지 않습니다.');
    if (!Number.isInteger(candidate.durationMs) || (candidate.durationMs as number) <= 0) throw new Error('clip durationMs 값이 올바르지 않습니다.');
    if ((candidate.startMs as number) + (candidate.durationMs as number) > playback.durationMs) throw new Error('clip 시간이 playback duration을 벗어났습니다.');
    if (!easings.includes(candidate.easing as AnimationEasing)) throw new Error('clip easing 값이 올바르지 않습니다.');
    const params = parseEffectParams(candidate.params);
    if (GIF_PRESET_DEFINITIONS.some(definition => definition.id === effectId)
      && params.direction !== undefined && params.direction !== 'ltr' && params.direction !== 'rtl') {
      throw new Error('overlay preset direction 값이 올바르지 않습니다.');
    }
    if (effectId === 'layer-light-sweep' && params.direction !== undefined && params.direction !== 'ltr' && params.direction !== 'rtl') {
      throw new Error('layer-light-sweep direction 값이 올바르지 않습니다.');
    }
    if (effectId === 'slide-in' && params.direction !== undefined && !['left', 'right', 'up', 'down'].includes(params.direction as string)) {
      throw new Error('slide-in direction 값이 올바르지 않습니다.');
    }
    if (effectId === 'shake' && params.direction !== undefined && params.direction !== 'horizontal' && params.direction !== 'vertical') {
      throw new Error('shake direction 값이 올바르지 않습니다.');
    }
    return {
      id,
      targetNodeIds,
      presetId: effectId,
      startMs: candidate.startMs as number,
      durationMs: candidate.durationMs as number,
      easing: candidate.easing as AnimationEasing,
      params: effectId === 'count-up'
        ? JSON.parse(JSON.stringify(normalizeCountUpParams(params))) as EffectParams
        : params,
    };
  });
  if (new Set(clips.map(clip => clip.id)).size !== clips.length) throw new Error('clip id는 중복될 수 없습니다.');
  return clips;
}

const IDENTITY_TRANSFORM: SceneTransform = {
  x: 0,
  y: 0,
  anchorX: 0.5,
  anchorY: 0.5,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0,
  opacity: 1,
};

export function createGifStudioProject(source: GifImageSource, snapshot: GifEditSnapshot): GifStudioProjectFileV2 {
  const hasSelection = snapshot.selection !== null;
  const nodeId = 'node:legacy-selection';
  const scene: SceneGraph = hasSelection
    ? {
        assets: [{ id: 'asset:legacy-selection', source: { kind: 'selection', selection: snapshot.selection! } }],
        nodes: [{
          id: nodeId,
          parentId: null,
          assetId: 'asset:legacy-selection',
          zIndex: 0,
          visible: true,
          transform: { ...IDENTITY_TRANSFORM },
        }],
      }
    : { assets: [], nodes: [] };
  return {
    schemaVersion: 2,
    source: createSourceFingerprint(source),
    scene,
    clips: hasSelection ? [{
      id: 'clip:legacy-preset',
      targetNodeIds: [nodeId],
      presetId: snapshot.presetId,
      startMs: 0,
      durationMs: snapshot.durationMs,
      easing: 'linear',
      params: {
        intensity: snapshot.intensity,
        accentColor: snapshot.accentColor,
        direction: snapshot.direction,
      },
    }] : [],
    playback: {
      durationMs: snapshot.durationMs,
      currentTimeMs: 0,
      loop: snapshot.loopCount !== 1,
      playbackRate: 1,
    },
    export: {
      width: Math.min(860, source.width),
      height: Math.max(2, Math.floor((source.height * Math.min(860, source.width) / Math.max(1, source.width)) / 2) * 2),
      frameRate: 15,
      loopCount: snapshot.loopCount,
      backgroundColor: null,
      colors: 128,
      dither: 'sierra2_4a',
      quality: 80,
      effort: 7,
      qualityPreset: 'balanced',
    },
    editor: {
      mode: 'regions',
      selectedNodeIds: [],
      selectedClipId: null,
    },
    snapshot,
  };
}

export function migrateGifStudioProjectV1(source: GifImageSource, project: GifStudioProjectFileV1): GifStudioProjectFileV2 {
  assertFingerprint(project.source, source);
  return createGifStudioProject(source, parseSnapshot(project.snapshot, source));
}

function parseV2(decoded: Record<string, unknown>, source: GifImageSource): GifStudioProjectFileV2 {
  const legacyKeys = ['schemaVersion', 'source', 'scene', 'clips', 'playback', 'export', 'snapshot'];
  const keys = [...legacyKeys, 'editor'];
  if (!hasExactKeys(decoded, keys) && !hasExactKeys(decoded, legacyKeys)) throw new Error('schemaVersion 2 프로젝트 키가 올바르지 않습니다.');
  const playback = parsePlayback(decoded.playback);
  const scene = parseScene(decoded.scene, source);
  const clips = parseClips(decoded.clips, scene, playback);
  return {
    schemaVersion: 2,
    source: assertFingerprint(decoded.source, source),
    scene,
    clips,
    playback,
    export: parseExport(decoded.export),
    editor: 'editor' in decoded
      ? parseEditor(decoded.editor, scene, clips)
      : { mode: 'regions', selectedNodeIds: [], selectedClipId: null },
    snapshot: parseSnapshot(decoded.snapshot, source),
  };
}

export function parseGifStudioProject(json: string, source: GifImageSource): GifStudioProjectFileV2 {
  if (new TextEncoder().encode(json).byteLength > GIF_STUDIO_PROJECT_MAX_BYTES) {
    throw new Error('프로젝트 JSON은 256KB 이하여야 합니다.');
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(json);
  } catch {
    throw new Error('유효한 JSON 프로젝트 파일이 아닙니다.');
  }
  if (!isRecord(decoded) || typeof decoded.schemaVersion !== 'number') throw new Error('프로젝트 최상위 형식이 올바르지 않습니다.');
  if (decoded.schemaVersion === 1) {
    if (!hasExactKeys(decoded, ['schemaVersion', 'source', 'snapshot'])) throw new Error('schemaVersion 1 프로젝트 키가 올바르지 않습니다.');
    const sourceFingerprint = assertFingerprint(decoded.source, source);
    const snapshot = parseSnapshot(decoded.snapshot, source);
    return migrateGifStudioProjectV1(source, { schemaVersion: 1, source: sourceFingerprint, snapshot });
  }
  if (decoded.schemaVersion === 2) return parseV2(decoded, source);
  throw new Error('지원하지 않는 schemaVersion입니다.');
}

export function serializeGifStudioProject(
  source: GifImageSource,
  value: GifEditSnapshot | GifStudioProjectFileV2,
) {
  const project = 'schemaVersion' in value ? value : createGifStudioProject(source, value);
  const json = JSON.stringify(project, null, 2);
  parseGifStudioProject(json, source);
  return json;
}
