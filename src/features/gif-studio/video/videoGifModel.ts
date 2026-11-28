export const VIDEO_GIF_MAX_SEGMENT_MS = 15_000;
export const VIDEO_GIF_MIN_CROP_SIZE = 2;

export type VideoProbe = {
  durationMs: number;
  width: number;
  height: number;
  codedWidth?: number;
  codedHeight?: number;
  fps: number | null;
  codec?: string;
  rotation?: number;
  format?: string | null;
};

export type VideoRange = { startMs: number; endMs: number };
export type VideoCrop = { x: number; y: number; w: number; h: number };
export type VideoGifFrameSamplingOptions = VideoRange & {
  fps: number;
  speed: number;
  reverse: boolean;
  pingPong: boolean;
};

export function frameStepMs(fps: number | null | undefined) {
  return Math.max(1, Math.round(1000 / (fps && Number.isFinite(fps) && fps > 0 ? fps : 30)));
}

export function clampVideoRange(range: VideoRange, durationMs: number, minimumMs = 1): VideoRange {
  const duration = Math.max(minimumMs, Math.round(durationMs));
  const minGap = Math.max(1, Math.min(duration, Math.round(minimumMs)));
  let startMs = Math.max(0, Math.min(duration - minGap, Math.round(range.startMs)));
  let endMs = Math.max(startMs + minGap, Math.min(duration, Math.round(range.endMs)));
  if (endMs - startMs > VIDEO_GIF_MAX_SEGMENT_MS) endMs = startMs + VIDEO_GIF_MAX_SEGMENT_MS;
  if (endMs > duration) {
    endMs = duration;
    startMs = Math.max(0, endMs - VIDEO_GIF_MAX_SEGMENT_MS);
  }
  return { startMs, endMs };
}

export function moveRangeBoundary(
  range: VideoRange,
  boundary: 'start' | 'end',
  valueMs: number,
  durationMs: number,
  minimumMs = 1,
) {
  const duration = Math.max(1, Math.round(durationMs));
  const gap = Math.max(1, Math.round(minimumMs));
  if (boundary === 'start') {
    return {
      startMs: Math.max(0, range.endMs - VIDEO_GIF_MAX_SEGMENT_MS, Math.min(range.endMs - gap, Math.round(valueMs))),
      endMs: range.endMs,
    };
  }
  return {
    startMs: range.startMs,
    endMs: Math.min(duration, range.startMs + VIDEO_GIF_MAX_SEGMENT_MS, Math.max(range.startMs + gap, Math.round(valueMs))),
  };
}

export function stepVideoTime(timeMs: number, direction: -1 | 1, fps: number | null | undefined, range: VideoRange) {
  const value = Math.round(timeMs + direction * frameStepMs(fps));
  return Math.max(range.startMs, Math.min(range.endMs, value));
}

export function videoGifSourceFrameTime(
  options: VideoGifFrameSamplingOptions,
  position: 'first' | 'last',
) {
  const segmentMs = Math.max(1, options.endMs - options.startMs);
  const fps = Math.max(1, options.fps);
  const speed = Math.max(0.0001, options.speed);
  const motionFrameCount = Math.max(1, Math.ceil(segmentMs * fps / (speed * 1000)));
  const lastForwardSample = Math.min(
    options.endMs - 1,
    options.startMs + Math.round((motionFrameCount - 1) * speed * 1000 / fps),
  );
  const preparedFirst = options.reverse ? lastForwardSample : options.startMs;
  const preparedLast = options.reverse ? options.startMs : lastForwardSample;
  if (position === 'first') return preparedFirst;
  return options.pingPong ? preparedFirst : preparedLast;
}

export function fullVideoCrop(width: number, height: number): VideoCrop {
  return { x: 0, y: 0, w: Math.max(2, Math.round(width)), h: Math.max(2, Math.round(height)) };
}

export function clampVideoCrop(crop: VideoCrop, sourceWidth: number, sourceHeight: number): VideoCrop {
  const width = Math.max(VIDEO_GIF_MIN_CROP_SIZE, Math.round(sourceWidth));
  const height = Math.max(VIDEO_GIF_MIN_CROP_SIZE, Math.round(sourceHeight));
  const x = Math.max(0, Math.min(width - VIDEO_GIF_MIN_CROP_SIZE, Math.round(crop.x)));
  const y = Math.max(0, Math.min(height - VIDEO_GIF_MIN_CROP_SIZE, Math.round(crop.y)));
  const w = Math.max(VIDEO_GIF_MIN_CROP_SIZE, Math.min(width - x, Math.round(crop.w)));
  const h = Math.max(VIDEO_GIF_MIN_CROP_SIZE, Math.min(height - y, Math.round(crop.h)));
  return { x, y, w, h };
}

export function cropFromPointerDelta(
  initial: VideoCrop,
  mode: 'move' | 'nw' | 'ne' | 'sw' | 'se',
  deltaX: number,
  deltaY: number,
  sourceWidth: number,
  sourceHeight: number,
) {
  const dx = Math.round(deltaX);
  const dy = Math.round(deltaY);
  const right = initial.x + initial.w;
  const bottom = initial.y + initial.h;
  if (mode === 'move') {
    return {
      ...initial,
      x: Math.max(0, Math.min(sourceWidth - initial.w, initial.x + dx)),
      y: Math.max(0, Math.min(sourceHeight - initial.h, initial.y + dy)),
    };
  }
  const left = mode === 'nw' || mode === 'sw'
    ? Math.max(0, Math.min(right - VIDEO_GIF_MIN_CROP_SIZE, initial.x + dx))
    : initial.x;
  const top = mode === 'nw' || mode === 'ne'
    ? Math.max(0, Math.min(bottom - VIDEO_GIF_MIN_CROP_SIZE, initial.y + dy))
    : initial.y;
  const nextRight = mode === 'ne' || mode === 'se'
    ? Math.max(left + VIDEO_GIF_MIN_CROP_SIZE, Math.min(sourceWidth, right + dx))
    : right;
  const nextBottom = mode === 'sw' || mode === 'se'
    ? Math.max(top + VIDEO_GIF_MIN_CROP_SIZE, Math.min(sourceHeight, bottom + dy))
    : bottom;
  return { x: left, y: top, w: nextRight - left, h: nextBottom - top };
}

export function createVideoGifJobId(randomValues?: Uint8Array) {
  const bytes = randomValues ?? crypto.getRandomValues(new Uint8Array(24));
  if (bytes.length < 16) throw new Error('jobId는 16바이트 이상의 난수가 필요합니다.');
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return `vg_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}`;
}

export function videoFilePathToUrl(filePath: string) {
  const normalized = filePath.replace(/\\/g, '/');
  const prefix = normalized.startsWith('/') ? 'file://' : 'file:///';
  return encodeURI(`${prefix}${normalized}`).replace(/#/g, '%23').replace(/\?/g, '%3F');
}
