import type {
  EffectParams,
  LayerEffectId,
  RuntimeTextAlign,
  RuntimeTextBaseline,
  RuntimeTextRenderSpec,
  Rect,
} from './types';

export interface LayerEffectDefinition {
  id: LayerEffectId;
  label: string;
  description: string;
  defaultDurationMs: number;
  requiresText: boolean;
}

export const LAYER_EFFECT_DEFINITIONS: readonly LayerEffectDefinition[] = [
  { id: 'text-flash', label: '텍스트 플래시', description: '밝기·투명도·글로우가 순간적으로 번쩍인 뒤 원래 상태로 돌아옵니다.', defaultDurationMs: 700, requiresText: false },
  { id: 'layer-light-sweep', label: '레이어 라이트 스윕', description: '사선 광택이 레이어의 불투명 픽셀 안에서만 지나갑니다.', defaultDurationMs: 1200, requiresText: false },
  { id: 'count-up', label: '숫자 카운트업', description: '레이어의 숫자를 지정한 형식에 맞춰 동적으로 증가시킵니다.', defaultDurationMs: 1200, requiresText: true },
  { id: 'pop-bounce', label: '팝 바운스', description: '레이어가 튀어 오르듯 나타난 뒤 원래 크기에 안정적으로 정착합니다.', defaultDurationMs: 700, requiresText: false },
  { id: 'slide-in', label: '슬라이드 인', description: '레이어가 지정한 방향과 거리에서 원래 위치로 들어옵니다.', defaultDurationMs: 700, requiresText: false },
  { id: 'fade-in', label: '페이드 인', description: '투명한 상태에서 레이어의 기본 불투명도까지 서서히 나타납니다.', defaultDurationMs: 600, requiresText: false },
  { id: 'shake', label: '흔들기', description: '레이어를 가로 또는 세로로 감쇠하며 흔듭니다.', defaultDurationMs: 650, requiresText: false },
  { id: 'glow-pulse', label: '글로우 펄스', description: '외곽 광채가 맥동한 뒤 레이어의 기본 상태로 돌아옵니다.', defaultDurationMs: 1000, requiresText: false },
] as const;

export function isLayerEffectId(value: unknown): value is LayerEffectId {
  return typeof value === 'string' && LAYER_EFFECT_DEFINITIONS.some(definition => definition.id === value);
}

export function getLayerEffectAvailability(effectId: LayerEffectId, context: { hasAsset: boolean; hasTextMetadata?: boolean }) {
  const definition = LAYER_EFFECT_DEFINITIONS.find(candidate => candidate.id === effectId);
  if (!definition) return { supported: false, reason: '알 수 없는 레이어 효과입니다.' } as const;
  if (!context.hasAsset) return { supported: false, reason: '렌더링할 수 있는 장면 노드 자산이 필요합니다.' } as const;
  return { supported: true, reason: null } as const;
}

function finite(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function shortString(value: unknown, fallback = '') {
  return typeof value === 'string' ? value.slice(0, 128) : fallback;
}

const TEXT_ALIGNS: RuntimeTextAlign[] = ['left', 'center', 'right'];
const TEXT_BASELINES: RuntimeTextBaseline[] = ['top', 'middle', 'alphabetic', 'bottom'];

export function normalizeCanvasColor(value: unknown, fallback = '#000000') {
  if (typeof value !== 'string') return fallback;
  const color = value.trim();
  if (/^#[0-9a-f]{3,4}$/i.test(color) || /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return color;
  const match = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?))?\s*\)$/i.exec(color);
  if (!match) return fallback;
  const channels = match.slice(1, 4).map(Number);
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  return channels.every(channel => channel <= 255) && alpha >= 0 && alpha <= 1 ? color : fallback;
}

export function createDefaultRuntimeTextRenderSpec(bounds?: Pick<Rect, 'width' | 'height'> | null): RuntimeTextRenderSpec {
  const boundsFontSize = bounds ? Math.min(bounds.height * 0.6, Math.max(12, bounds.width * 0.2)) : 32;
  return {
    fontFamily: 'sans-serif',
    fontSize: finite(boundsFontSize, 32, 12, 256),
    fontWeight: '400',
    fontStyle: 'normal',
    color: '#000000',
    textAlign: 'center',
    textBaseline: 'middle',
  };
}

export function normalizeRuntimeTextRenderSpec(value: unknown): RuntimeTextRenderSpec | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const fontStyle = candidate.fontStyle === 'italic' || candidate.fontStyle === 'oblique' ? candidate.fontStyle : 'normal';
  return {
    fontFamily: shortString(candidate.fontFamily, 'sans-serif') || 'sans-serif',
    fontSize: finite(candidate.fontSize, 32, 1, 2048),
    fontWeight: shortString(candidate.fontWeight, '400') || '400',
    fontStyle,
    color: normalizeCanvasColor(candidate.color),
    textAlign: TEXT_ALIGNS.includes(candidate.textAlign as RuntimeTextAlign) ? candidate.textAlign as RuntimeTextAlign : 'center',
    textBaseline: TEXT_BASELINES.includes(candidate.textBaseline as RuntimeTextBaseline) ? candidate.textBaseline as RuntimeTextBaseline : 'middle',
  };
}

export interface CountUpParams {
  start: number;
  end: number;
  decimals: number;
  thousandsSeparator: string;
  prefix: string;
  suffix: string;
  valueEasing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
  textStyle: RuntimeTextRenderSpec | null;
}

export function normalizeCountUpParams(params: EffectParams): CountUpParams {
  const easing = params.valueEasing;
  return {
    start: finite(params.start, 0, -1_000_000_000_000, 1_000_000_000_000),
    end: finite(params.end, 0, -1_000_000_000_000, 1_000_000_000_000),
    decimals: Math.round(finite(params.decimals, 0, 0, 6)),
    thousandsSeparator: shortString(params.thousandsSeparator, ',').slice(0, 1),
    prefix: shortString(params.prefix).slice(0, 64),
    suffix: shortString(params.suffix).slice(0, 64),
    valueEasing: easing === 'ease-in' || easing === 'ease-out' || easing === 'ease-in-out' ? easing : 'linear',
    textStyle: normalizeRuntimeTextRenderSpec(params.textStyle),
  };
}

export function formatCountUpValue(value: number, params: Pick<CountUpParams, 'decimals' | 'thousandsSeparator' | 'prefix' | 'suffix'>) {
  const fixed = value.toFixed(params.decimals);
  const [integer, fraction] = fixed.split('.');
  const grouped = params.thousandsSeparator
    ? integer.replace(/\B(?=(\d{3})+(?!\d))/g, params.thousandsSeparator)
    : integer;
  return `${params.prefix}${grouped}${fraction === undefined ? '' : `.${fraction}`}${params.suffix}`;
}
