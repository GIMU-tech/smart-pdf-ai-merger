import { Copy, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../../ui/primitives/Button';
import { LAYER_EFFECT_DEFINITIONS } from '../model/layerEffects';
import type { AnimationClip, EffectParamValue, LayerEffectId } from '../model/types';

interface LayerMotionPanelProps {
  clips: readonly AnimationClip[];
  selectedNodeIds: readonly string[];
  selectedClipId: string | null;
  preparedEffectId?: LayerEffectId;
  onSelectClip: (clipId: string | null) => void;
  onAddEffect: (effectId: LayerEffectId) => void;
  onDeleteClip: () => void;
  onDuplicateClip: () => void;
  onUpdateClip: (patch: Partial<AnimationClip>) => void;
  onUpdateParams: (patch: Record<string, EffectParamValue>) => void;
  onEditGestureStart: () => void;
  onEditGestureEnd: () => void;
}

const inputClass = 'mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 text-xs font-bold text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:bg-disabled disabled:text-disabled-text';

export function LayerMotionPanel({
  clips,
  selectedNodeIds,
  selectedClipId,
  preparedEffectId,
  onSelectClip,
  onAddEffect,
  onDeleteClip,
  onDuplicateClip,
  onUpdateClip,
  onUpdateParams,
  onEditGestureStart,
  onEditGestureEnd,
}: LayerMotionPanelProps) {
  const [effectId, setEffectId] = useState<LayerEffectId>('text-flash');
  useEffect(() => {
    if (preparedEffectId) setEffectId(preparedEffectId);
  }, [preparedEffectId]);
  const selectedClip = clips.find(clip => clip.id === selectedClipId) ?? null;
  const selectedDefinition = LAYER_EFFECT_DEFINITIONS.find(definition => definition.id === selectedClip?.presetId);
  const gestureProps = {
    onFocus: onEditGestureStart,
    onPointerDown: onEditGestureStart,
    onPointerUp: onEditGestureEnd,
    onPointerCancel: onEditGestureEnd,
    onBlur: onEditGestureEnd,
    onKeyUp: onEditGestureEnd,
  };
  const numberParam = (key: string, fallback: number) => typeof selectedClip?.params[key] === 'number' ? selectedClip.params[key] as number : fallback;
  const stringParam = (key: string, fallback = '') => typeof selectedClip?.params[key] === 'string' ? selectedClip.params[key] as string : fallback;
  const textStyle = selectedClip?.params.textStyle && typeof selectedClip.params.textStyle === 'object' && !Array.isArray(selectedClip.params.textStyle)
    ? selectedClip.params.textStyle as Record<string, EffectParamValue>
    : {};
  const patchTextStyle = (patch: Record<string, EffectParamValue>) => onUpdateParams({ textStyle: { ...textStyle, ...patch } });

  return (
    <div className="shrink-0 p-panel">
      <fieldset>
        <legend className="text-sm font-extrabold text-primary">레이어 모션</legend>
        <p className="mt-1 text-[11px] font-semibold leading-4 text-muted">선택한 {selectedNodeIds.length}개 노드에 효과를 추가합니다.</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {LAYER_EFFECT_DEFINITIONS.map(definition => (
            <button
              key={definition.id}
              type="button"
              aria-pressed={effectId === definition.id}
              onClick={() => setEffectId(definition.id)}
              className={`rounded-control border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${effectId === definition.id ? 'border-action bg-selected' : 'border-border bg-panel hover:bg-subtle'}`}
            >
              <span className="block text-xs font-extrabold text-primary">{definition.label}</span>
              <span className="mt-1 block text-[10px] font-semibold leading-4 text-muted">{definition.description}</span>
            </button>
          ))}
        </div>
        <Button className="mt-3 w-full" size="sm" disabled={selectedNodeIds.length === 0} startIcon={<Plus className="size-4" />} onClick={() => onAddEffect(effectId)}>
          선택 노드에 효과 추가
        </Button>
      </fieldset>

      <fieldset className="mt-5 border-t border-border pt-4">
        <legend className="text-sm font-extrabold text-primary">클립 편집</legend>
        {clips.length === 0 ? (
          <p className="mt-3 rounded-control border border-dashed border-border px-3 py-4 text-center text-[11px] font-semibold text-muted">추가된 모션 클립이 없습니다.</p>
        ) : (
          <>
            <label className="mt-3 block text-[11px] font-extrabold text-muted">
              편집할 클립
              <select value={selectedClipId ?? ''} onChange={event => onSelectClip(event.target.value || null)} className={inputClass}>
                <option value="">클립 선택</option>
                {clips.map((clip, index) => {
                  const label = LAYER_EFFECT_DEFINITIONS.find(definition => definition.id === clip.presetId)?.label ?? clip.presetId;
                  return <option key={clip.id} value={clip.id}>{index + 1}. {label} · {clip.targetNodeIds.length}개 노드</option>;
                })}
              </select>
            </label>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <Button variant="outline" size="sm" disabled={!selectedClip} startIcon={<Copy className="size-3.5" />} onClick={onDuplicateClip}>복제</Button>
              <Button variant="destructive" size="sm" disabled={!selectedClip} startIcon={<Trash2 className="size-3.5" />} onClick={onDeleteClip}>삭제</Button>
            </div>
          </>
        )}

        {selectedClip && (
          <div className="mt-4 space-y-3 rounded-control border border-border bg-subtle p-3">
            <p className="text-xs font-extrabold text-primary">{selectedDefinition?.label ?? selectedClip.presetId}</p>
            <label className="block text-[11px] font-extrabold text-muted">
              이징
              <select value={selectedClip.easing} onChange={event => onUpdateClip({ easing: event.target.value as AnimationClip['easing'] })} className={inputClass}>
                <option value="linear">일정하게</option><option value="ease-in">천천히 시작</option><option value="ease-out">부드럽게 끝</option><option value="ease-in-out">양끝 부드럽게</option>
              </select>
            </label>
            {selectedClip.presetId === 'count-up' && (
              <fieldset className="grid grid-cols-2 gap-2">
                <legend className="col-span-2 text-[11px] font-extrabold text-secondary">숫자와 글자 스타일</legend>
                <NumberInput label="시작 값" value={numberParam('start', 0)} onChange={value => onUpdateParams({ start: value })} gestureProps={gestureProps} />
                <NumberInput label="끝 값" value={numberParam('end', 100)} onChange={value => onUpdateParams({ end: value })} gestureProps={gestureProps} />
                <NumberInput label="소수 자릿수" value={numberParam('decimals', 0)} min={0} max={6} step={1} onChange={value => onUpdateParams({ decimals: value })} gestureProps={gestureProps} />
                <TextInput label="천 단위 구분자" value={stringParam('thousandsSeparator', ',')} maxLength={1} onChange={value => onUpdateParams({ thousandsSeparator: value })} gestureProps={gestureProps} />
                <TextInput label="접두사" value={stringParam('prefix')} onChange={value => onUpdateParams({ prefix: value })} gestureProps={gestureProps} />
                <TextInput label="접미사" value={stringParam('suffix')} onChange={value => onUpdateParams({ suffix: value })} gestureProps={gestureProps} />
                <TextInput label="폰트" value={typeof textStyle.fontFamily === 'string' ? textStyle.fontFamily : 'sans-serif'} onChange={value => patchTextStyle({ fontFamily: value })} gestureProps={gestureProps} />
                <NumberInput label="폰트 크기" value={typeof textStyle.fontSize === 'number' ? textStyle.fontSize : 32} min={1} max={2048} onChange={value => patchTextStyle({ fontSize: value })} gestureProps={gestureProps} />
                <TextInput label="폰트 굵기" value={typeof textStyle.fontWeight === 'string' ? textStyle.fontWeight : '700'} onChange={value => patchTextStyle({ fontWeight: value })} gestureProps={gestureProps} />
                <ColorInput label="글자 색상" value={typeof textStyle.color === 'string' ? textStyle.color : '#111827'} onChange={value => patchTextStyle({ color: value })} gestureProps={gestureProps} />
              </fieldset>
            )}
            {(selectedClip.presetId === 'text-flash' || selectedClip.presetId === 'pop-bounce' || selectedClip.presetId === 'glow-pulse') && (
              <RangeInput label="강도" value={numberParam('intensity', 1)} min={0} max={1} step={0.01} onChange={value => onUpdateParams({ intensity: value })} gestureProps={gestureProps} />
            )}
            {(selectedClip.presetId === 'text-flash' || selectedClip.presetId === 'glow-pulse' || selectedClip.presetId === 'layer-light-sweep') && (
              <ColorInput label="효과 색상" value={stringParam('color', '#ffffff')} onChange={value => onUpdateParams({ color: value })} gestureProps={gestureProps} />
            )}
            {selectedClip.presetId === 'layer-light-sweep' && (
              <>
                <SelectInput label="방향" value={stringParam('direction', 'ltr')} options={[['ltr', '왼쪽 → 오른쪽'], ['rtl', '오른쪽 → 왼쪽']]} onChange={value => onUpdateParams({ direction: value })} />
                <RangeInput label="광택 폭" value={numberParam('width', 0.24)} min={0.02} max={1} step={0.01} onChange={value => onUpdateParams({ width: value })} gestureProps={gestureProps} />
                <RangeInput label="불투명도" value={numberParam('opacity', 0.8)} min={0} max={1} step={0.01} onChange={value => onUpdateParams({ opacity: value })} gestureProps={gestureProps} />
                <NumberInput label="블러" value={numberParam('blur', 8)} min={0} max={128} onChange={value => onUpdateParams({ blur: value })} gestureProps={gestureProps} />
              </>
            )}
            {selectedClip.presetId === 'slide-in' && (
              <><SelectInput label="진입 방향" value={stringParam('direction', 'left')} options={[['left', '왼쪽'], ['right', '오른쪽'], ['up', '위'], ['down', '아래']]} onChange={value => onUpdateParams({ direction: value })} /><NumberInput label="이동 거리(px)" value={numberParam('distance', 80)} min={0} max={8192} onChange={value => onUpdateParams({ distance: value })} gestureProps={gestureProps} /></>
            )}
            {selectedClip.presetId === 'shake' && (
              <><SelectInput label="흔들림 방향" value={stringParam('direction', 'horizontal')} options={[['horizontal', '가로'], ['vertical', '세로']]} onChange={value => onUpdateParams({ direction: value })} /><NumberInput label="거리(px)" value={numberParam('distance', 12)} min={0} max={512} onChange={value => onUpdateParams({ distance: value })} gestureProps={gestureProps} /><NumberInput label="반복 횟수" value={numberParam('cycles', 2.5)} min={0.5} max={20} step={0.5} onChange={value => onUpdateParams({ cycles: value })} gestureProps={gestureProps} /></>
            )}
          </div>
        )}
      </fieldset>
    </div>
  );
}

type GestureProps = Record<string, (() => void) | undefined>;
function NumberInput({ label, value, onChange, gestureProps, min, max, step = 1 }: { label: string; value: number; onChange: (value: number) => void; gestureProps: GestureProps; min?: number; max?: number; step?: number }) {
  return <label className="block text-[11px] font-extrabold text-muted">{label}<input type="number" value={value} min={min} max={max} step={step} onChange={event => onChange(Number(event.target.value))} {...gestureProps} className={inputClass} /></label>;
}
function TextInput({ label, value, onChange, gestureProps, maxLength = 64 }: { label: string; value: string; onChange: (value: string) => void; gestureProps: GestureProps; maxLength?: number }) {
  return <label className="block text-[11px] font-extrabold text-muted">{label}<input type="text" value={value} maxLength={maxLength} onChange={event => onChange(event.target.value)} {...gestureProps} className={inputClass} /></label>;
}
function ColorInput({ label, value, onChange, gestureProps }: { label: string; value: string; onChange: (value: string) => void; gestureProps: GestureProps }) {
  return <label className="block text-[11px] font-extrabold text-muted">{label}<input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'} onChange={event => onChange(event.target.value)} {...gestureProps} className="mt-1 h-control-sm w-full cursor-pointer rounded-control border border-border-strong bg-panel p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" /></label>;
}
function RangeInput({ label, value, onChange, gestureProps, min, max, step }: { label: string; value: number; onChange: (value: number) => void; gestureProps: GestureProps; min: number; max: number; step: number }) {
  return <label className="block text-[11px] font-extrabold text-muted"><span className="flex justify-between gap-2"><span>{label}</span><span>{value}</span></span><input type="range" value={value} min={min} max={max} step={step} onChange={event => onChange(Number(event.target.value))} {...gestureProps} className="mt-2 w-full accent-gif focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" /></label>;
}
function SelectInput({ label, value, options, onChange }: { label: string; value: string; options: Array<[string, string]>; onChange: (value: string) => void }) {
  return <label className="block text-[11px] font-extrabold text-muted">{label}<select value={value} onChange={event => onChange(event.target.value)} className={inputClass}>{options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}</select></label>;
}
