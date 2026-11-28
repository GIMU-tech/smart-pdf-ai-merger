import { forwardRef, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { clampVideoCrop, cropFromPointerDelta, type VideoCrop, type VideoProbe } from './videoGifModel';

type Props = {
  src: string;
  probe: VideoProbe;
  crop: VideoCrop;
  playheadMs: number;
  onCropChange: (crop: VideoCrop) => void;
  onPreviewError: () => void;
};

type Gesture = {
  pointerId: number;
  mode: 'move' | 'nw' | 'ne' | 'sw' | 'se';
  clientX: number;
  clientY: number;
  crop: VideoCrop;
};

export const VideoCropPreview = forwardRef<HTMLVideoElement, Props>(function VideoCropPreview(
  { src, probe, crop, playheadMs, onCropChange, onPreviewError },
  ref,
) {
  const stageRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const left = (crop.x / probe.width) * 100;
  const top = (crop.y / probe.height) * 100;
  const width = (crop.w / probe.width) * 100;
  const height = (crop.h / probe.height) * 100;

  const begin = (event: ReactPointerEvent<HTMLElement>, mode: Gesture['mode']) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gestureRef.current = { pointerId: event.pointerId, mode, clientX: event.clientX, clientY: event.clientY, crop };
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!gesture || gesture.pointerId !== event.pointerId || !bounds?.width || !bounds.height) return;
    const deltaX = ((event.clientX - gesture.clientX) / bounds.width) * probe.width;
    const deltaY = ((event.clientY - gesture.clientY) / bounds.height) * probe.height;
    onCropChange(cropFromPointerDelta(gesture.crop, gesture.mode, deltaX, deltaY, probe.width, probe.height));
  };
  const end = (event: ReactPointerEvent<HTMLElement>) => {
    if (gestureRef.current?.pointerId === event.pointerId) gestureRef.current = null;
  };

  return (
    <section className="rounded-panel border border-border bg-panel p-panel shadow-panel" aria-labelledby="video-preview-heading">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 id="video-preview-heading" className="text-sm font-extrabold text-primary">영상 미리보기</h3>
          <p className="mt-0.5 text-[11px] font-semibold text-muted">핑크 영역을 드래그하거나 모서리를 조절하세요.</p>
        </div>
        <span className="text-[11px] font-bold tabular-nums text-muted">{(playheadMs / 1000).toFixed(3)}초</span>
      </div>
      <div
        ref={stageRef}
        className="relative mx-auto mt-4 max-h-[52vh] w-full overflow-hidden rounded-control bg-slate-950"
        style={{ aspectRatio: `${probe.width} / ${probe.height}` }}
      >
        <video
          ref={ref}
          src={src}
          className="h-full w-full object-contain"
          muted
          playsInline
          preload="metadata"
          onError={onPreviewError}
          aria-label="선택한 영상 프레임"
        />
        <div
          className="absolute touch-none cursor-move border-2 border-pink-500 shadow-[0_0_0_9999px_rgb(2_6_23/0.2)] focus-visible:ring-2 focus-visible:ring-white"
          style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }}
          role="application"
          tabIndex={0}
          aria-label={`자르기 영역 x ${crop.x}, y ${crop.y}, 너비 ${crop.w}, 높이 ${crop.h}`}
          onPointerDown={event => begin(event, 'move')}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onKeyDown={event => {
            const amount = event.shiftKey ? 10 : 1;
            const dx = event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0;
            const dy = event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0;
            if (dx || dy) {
              event.preventDefault();
              onCropChange(clampVideoCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, probe.width, probe.height));
            }
          }}
        >
          {(['nw', 'ne', 'sw', 'se'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              aria-label={`${mode} 모서리 크기 조절`}
              className={`absolute size-4 touch-none rounded-full border-2 border-white bg-pink-600 focus-visible:ring-2 focus-visible:ring-focus ${
                mode === 'nw' ? '-left-2 -top-2 cursor-nwse-resize' :
                mode === 'ne' ? '-right-2 -top-2 cursor-nesw-resize' :
                mode === 'sw' ? '-bottom-2 -left-2 cursor-nesw-resize' : '-bottom-2 -right-2 cursor-nwse-resize'
              }`}
              onPointerDown={event => { event.stopPropagation(); begin(event, mode); }}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
            />
          ))}
        </div>
      </div>
    </section>
  );
});
