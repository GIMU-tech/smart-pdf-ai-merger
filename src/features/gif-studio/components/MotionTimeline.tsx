import { Pause, Play, RotateCcw } from 'lucide-react';
import { useState, type PointerEvent as ReactPointerEvent } from 'react';
import { LAYER_EFFECT_DEFINITIONS } from '../model/layerEffects';
import { clampClipTiming, moveClipBy, resizeClipBy } from '../model/motionEditor';
import type { AnimationClip } from '../model/types';

interface MotionTimelineProps {
  clips: readonly AnimationClip[];
  selectedClipId: string | null;
  durationMs: number;
  currentTimeMs: number;
  isPlaying: boolean;
  prefersReducedMotion: boolean;
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<AnimationClip>) => void;
  onDurationChange: (durationMs: number) => void;
  onScrub: (timeMs: number) => void;
  onTogglePlayback: () => void;
  onRestart: () => void;
  onEditGestureStart: () => void;
  onEditGestureEnd: () => void;
}

const timeLabel = (timeMs: number) => `${(timeMs / 1000).toFixed(2)}초`;
const numberClass = 'h-7 w-full rounded-control border border-border-strong bg-panel px-2 text-[11px] font-bold text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

export function MotionTimeline({
  clips,
  selectedClipId,
  durationMs,
  currentTimeMs,
  isPlaying,
  prefersReducedMotion,
  onSelectClip,
  onUpdateClip,
  onDurationChange,
  onScrub,
  onTogglePlayback,
  onRestart,
  onEditGestureStart,
  onEditGestureEnd,
}: MotionTimelineProps) {
  const [liveMessage, setLiveMessage] = useState('');

  const beginDrag = (event: ReactPointerEvent, clip: AnimationClip, kind: 'move' | 'resize') => {
    event.preventDefault();
    event.stopPropagation();
    onSelectClip(clip.id);
    onEditGestureStart();
    const startX = event.clientX;
    const track = event.currentTarget.closest('[data-timeline-track]') as HTMLElement | null;
    const trackWidth = Math.max(1, track?.getBoundingClientRect().width ?? 1);
    const handleMove = (moveEvent: PointerEvent) => {
      const deltaMs = ((moveEvent.clientX - startX) / trackWidth) * durationMs;
      const next = kind === 'move' ? moveClipBy(clip, deltaMs, durationMs) : resizeClipBy(clip, deltaMs, durationMs);
      onUpdateClip(clip.id, next);
      setLiveMessage(`${kind === 'move' ? '시작' : '길이'} ${timeLabel(kind === 'move' ? next.startMs : next.durationMs)}`);
    };
    const handleEnd = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
      onEditGestureEnd();
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
  };

  return (
    <section className="min-w-0 shrink-0 border-t border-border bg-panel-translucent p-3" aria-labelledby="motion-timeline-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 id="motion-timeline-heading" className="text-xs font-extrabold text-primary">모션 타임라인</h3>
          <span className="text-[10px] font-bold text-muted">{timeLabel(currentTimeMs)} / {timeLabel(durationMs)}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={onRestart} className="grid size-8 place-items-center rounded-control border border-border bg-panel text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" aria-label="타임라인 처음으로"><RotateCcw className="size-3.5" aria-hidden="true" /></button>
          <button type="button" onClick={onTogglePlayback} disabled={prefersReducedMotion || clips.length === 0} className="inline-flex h-8 items-center gap-1.5 rounded-control bg-action px-3 text-[11px] font-extrabold text-on-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:bg-disabled disabled:text-disabled-text" aria-label={isPlaying ? '모션 미리보기 정지' : '모션 미리보기 재생'}>{isPlaying ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}{isPlaying ? '정지' : '재생'}</button>
        </div>
      </div>

      <label className="mt-2 block text-[10px] font-bold text-muted">
        현재 시간
        <input type="range" min={0} max={durationMs} step={10} value={Math.min(currentTimeMs, durationMs)} onChange={event => onScrub(Number(event.target.value))} className="mt-1 w-full accent-gif focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" aria-valuetext={`${timeLabel(currentTimeMs)} / ${timeLabel(durationMs)}`} />
      </label>

      <div className="mt-2 max-h-44 space-y-1.5 overflow-y-auto" aria-label="모션 클립 행">
        {clips.length === 0 && <p className="rounded-control border border-dashed border-border px-3 py-3 text-center text-[11px] font-semibold text-muted">레이어를 선택하고 효과를 추가하면 클립이 표시됩니다.</p>}
        {clips.map((clip, index) => {
          const selected = clip.id === selectedClipId;
          const left = (clip.startMs / durationMs) * 100;
          const width = Math.max(1, (clip.durationMs / durationMs) * 100);
          const label = LAYER_EFFECT_DEFINITIONS.find(definition => definition.id === clip.presetId)?.label ?? clip.presetId;
          return (
            <div key={clip.id} className={`grid grid-cols-[86px_minmax(120px,1fr)_72px_72px] items-center gap-2 rounded-control border p-1.5 ${selected ? 'border-action bg-selected' : 'border-border bg-panel'}`}>
              <button type="button" onClick={() => onSelectClip(clip.id)} className="truncate rounded px-1 text-left text-[10px] font-extrabold text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" aria-label={`${index + 1}번 ${label} 클립 선택`}>{index + 1}. {label}</button>
              <div data-timeline-track className="relative h-7 overflow-hidden rounded bg-subtle">
                <button
                  type="button"
                  aria-hidden="false"
                  aria-label={`${label} 클립. 시작 ${timeLabel(clip.startMs)}, 길이 ${timeLabel(clip.durationMs)}. 화살표로 이동, Shift+화살표로 길이 조절`}
                  onPointerDown={event => beginDrag(event, clip, 'move')}
                  onKeyDown={event => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    event.preventDefault();
                    const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.ctrlKey || event.metaKey ? 10 : 50);
                    const next = event.shiftKey ? resizeClipBy(clip, delta, durationMs) : moveClipBy(clip, delta, durationMs);
                    onUpdateClip(clip.id, next);
                    setLiveMessage(`${label} ${event.shiftKey ? '길이' : '시작'} ${timeLabel(event.shiftKey ? next.durationMs : next.startMs)}`);
                  }}
                  className={`absolute top-1 h-5 min-w-3 cursor-grab rounded-sm border text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 ${selected ? 'border-action bg-action' : 'border-gif bg-gif'}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                >
                  <span className="sr-only">{label}</span>
                  <span onPointerDown={event => beginDrag(event, clip, 'resize')} className="absolute inset-y-0 right-0 w-2 cursor-ew-resize border-l border-white/70" aria-hidden="true" />
                </button>
              </div>
              <label className="text-[9px] font-bold text-muted">시작(ms)<input type="number" min={0} max={durationMs - 100} step={50} value={clip.startMs} onChange={event => onUpdateClip(clip.id, clampClipTiming(Number(event.target.value), clip.durationMs, durationMs))} onFocus={onEditGestureStart} onBlur={onEditGestureEnd} className={numberClass} /></label>
              <label className="text-[9px] font-bold text-muted">길이(ms)<input type="number" min={100} max={durationMs} step={50} value={clip.durationMs} onChange={event => onUpdateClip(clip.id, clampClipTiming(clip.startMs, Number(event.target.value), durationMs))} onFocus={onEditGestureStart} onBlur={onEditGestureEnd} className={numberClass} /></label>
            </div>
          );
        })}
      </div>

      <label className="mt-2 grid grid-cols-[1fr_92px] items-center gap-2 text-[10px] font-extrabold text-muted">
        전체 길이(ms)
        <input type="number" min={600} max={600000} step={100} value={durationMs} onChange={event => onDurationChange(Number(event.target.value))} onFocus={onEditGestureStart} onBlur={onEditGestureEnd} className={numberClass} />
      </label>
      {prefersReducedMotion && <p className="mt-2 text-[10px] font-semibold text-muted">동작 줄이기 설정으로 자동 재생은 꺼져 있습니다. scrubber로 프레임을 확인할 수 있습니다.</p>}
      <p className="sr-only" aria-live="polite">{liveMessage}</p>
    </section>
  );
}
