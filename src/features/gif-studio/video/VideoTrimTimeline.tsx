import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../../../ui/primitives/Button';
import { frameStepMs, moveRangeBoundary, stepVideoTime, type VideoRange } from './videoGifModel';

type Props = {
  durationMs: number;
  fps: number | null;
  range: VideoRange;
  playheadMs: number;
  onRangeChange: (range: VideoRange) => void;
  onPlayheadChange: (timeMs: number) => void;
};

function seconds(ms: number) {
  return (ms / 1000).toFixed(3);
}

export function VideoTrimTimeline({ durationMs, fps, range, playheadMs, onRangeChange, onPlayheadChange }: Props) {
  const frameMs = frameStepMs(fps);
  const startPercent = (range.startMs / durationMs) * 100;
  const endPercent = (range.endMs / durationMs) * 100;
  const playheadPercent = (playheadMs / durationMs) * 100;
  const updateBoundary = (boundary: 'start' | 'end', value: number) => {
    const next = moveRangeBoundary(range, boundary, value, durationMs, frameMs);
    onRangeChange(next);
    onPlayheadChange(boundary === 'start' ? next.startMs : next.endMs);
  };

  return (
    <section className="rounded-panel border border-border bg-panel p-panel shadow-panel" aria-labelledby="video-trim-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id="video-trim-heading" className="text-sm font-extrabold text-primary">구간 편집</h3>
          <p className="mt-0.5 text-[11px] font-semibold text-muted">
            {seconds(range.startMs)}초 – {seconds(range.endMs)}초 · {(range.endMs - range.startMs) / 1000}초
          </p>
        </div>
        <span className="rounded-control bg-gif-subtle px-2.5 py-1 text-[11px] font-bold text-gif">
          1프레임 ≈ {frameMs}ms
        </span>
      </div>

      <div className="relative mt-5 h-3 rounded-full bg-subtle" aria-hidden="true">
        <span className="absolute inset-y-0 rounded-full bg-gif/30" style={{ left: `${startPercent}%`, right: `${100 - endPercent}%` }} />
        <span className="absolute -top-1 h-5 w-0.5 bg-gif" style={{ left: `${playheadPercent}%` }} />
      </div>

      <label className="mt-4 block text-[11px] font-bold text-secondary">
        시작 핸들
        <input
          className="mt-1 w-full accent-pink-600"
          type="range"
          min={0}
          max={Math.max(1, range.endMs - frameMs)}
          step={1}
          value={range.startMs}
          onChange={event => updateBoundary('start', Number(event.currentTarget.value))}
        />
      </label>
      <label className="mt-2 block text-[11px] font-bold text-secondary">
        종료 핸들
        <input
          className="mt-1 w-full accent-pink-600"
          type="range"
          min={Math.min(durationMs, range.startMs + frameMs)}
          max={durationMs}
          step={1}
          value={range.endMs}
          onChange={event => updateBoundary('end', Number(event.currentTarget.value))}
        />
      </label>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-[11px] font-bold text-secondary">
          시작 시간 (초)
          <input
            className="mt-1 h-control-md w-full rounded-control border border-border-strong bg-panel px-3 text-sm font-bold text-primary focus-visible:ring-2 focus-visible:ring-focus"
            type="number"
            min={0}
            max={(range.endMs - frameMs) / 1000}
            step={0.001}
            value={seconds(range.startMs)}
            onChange={event => updateBoundary('start', Number(event.currentTarget.value) * 1000)}
          />
        </label>
        <label className="text-[11px] font-bold text-secondary">
          종료 시간 (초)
          <input
            className="mt-1 h-control-md w-full rounded-control border border-border-strong bg-panel px-3 text-sm font-bold text-primary focus-visible:ring-2 focus-visible:ring-focus"
            type="number"
            min={(range.startMs + frameMs) / 1000}
            max={durationMs / 1000}
            step={0.001}
            value={seconds(range.endMs)}
            onChange={event => updateBoundary('end', Number(event.currentTarget.value) * 1000)}
          />
        </label>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          startIcon={<ChevronLeft className="size-4" />}
          onClick={() => onPlayheadChange(stepVideoTime(playheadMs, -1, fps, range))}
        >
          이전 프레임
        </Button>
        <Button
          variant="outline"
          size="sm"
          startIcon={<ChevronRight className="size-4" />}
          onClick={() => onPlayheadChange(stepVideoTime(playheadMs, 1, fps, range))}
        >
          다음 프레임
        </Button>
        <span className="ml-auto text-[11px] font-bold tabular-nums text-muted">{seconds(playheadMs)}초</span>
      </div>
    </section>
  );
}

