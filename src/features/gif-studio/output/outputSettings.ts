export type GifQualityPreset = 'high' | 'balanced' | 'light' | 'custom';

export type GifOutputSettings = {
  width: number;
  fps: number;
  colors: number;
  dither: 'none' | 'sierra2_4a' | 'floyd_steinberg';
  loopCount: number;
  qualityPreset: GifQualityPreset;
  quality: number;
  effort: number;
};

export const GIF_LOOP_COUNT_MAX = 1000;

export const GIF_QUALITY_PRESETS: Record<Exclude<GifQualityPreset, 'custom'>, Omit<GifOutputSettings, 'width' | 'fps' | 'loopCount' | 'qualityPreset'>> = {
  high: { colors: 256, dither: 'sierra2_4a', quality: 92, effort: 9 },
  balanced: { colors: 128, dither: 'sierra2_4a', quality: 80, effort: 7 },
  light: { colors: 64, dither: 'none', quality: 60, effort: 4 },
};

export const DEFAULT_GIF_OUTPUT_SETTINGS: GifOutputSettings = {
  width: 860,
  fps: 15,
  loopCount: 0,
  qualityPreset: 'balanced',
  ...GIF_QUALITY_PRESETS.balanced,
};

export type GifOutputEstimate = {
  width: number;
  height: number;
  durationMs: number;
  frameCount: number;
  minBytes: number;
  maxBytes: number;
  violations: string[];
};

export function applyGifQualityPreset(settings: GifOutputSettings, preset: Exclude<GifQualityPreset, 'custom'>): GifOutputSettings {
  return { ...settings, ...GIF_QUALITY_PRESETS[preset], qualityPreset: preset };
}

export function customizeGifOutput(settings: GifOutputSettings, patch: Partial<GifOutputSettings>): GifOutputSettings {
  return { ...settings, ...patch, qualityPreset: patch.qualityPreset ?? 'custom' };
}

export function gifFrameTimeMs(durationMs: number, frameCount: number, frameIndex: number) {
  const safeDurationMs = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  const safeFrameCount = Math.max(1, Math.floor(Number.isFinite(frameCount) ? frameCount : 1));
  const safeFrameIndex = Math.max(0, Math.min(safeFrameCount - 1, Math.floor(Number.isFinite(frameIndex) ? frameIndex : 0)));
  return safeDurationMs * safeFrameIndex / safeFrameCount;
}

export function lastGifFrameTimeMs(durationMs: number, frameCount: number) {
  return gifFrameTimeMs(durationMs, frameCount, Math.max(0, frameCount - 1));
}

export function toDesignGifEncoderSettings(settings: GifOutputSettings) {
  return {
    width: settings.width,
    fps: settings.fps,
    loopCount: settings.loopCount,
    colors: settings.colors,
    dither: settings.dither === 'none' ? 0 : settings.dither === 'floyd_steinberg' ? 0.9 : 0.75,
    effort: settings.effort,
  };
}

export function estimateGifOutput(input: {
  sourceWidth: number;
  sourceHeight: number;
  durationMs: number;
  settings: GifOutputSettings;
  maxWidth: number;
  maxFrames: number;
  maxDurationMs: number;
  maxOutputPixels?: number;
}): GifOutputEstimate {
  const width = Math.max(2, Math.min(input.maxWidth, Math.round(input.settings.width / 2) * 2));
  const height = Math.max(2, Math.floor((input.sourceHeight * width / Math.max(1, input.sourceWidth)) / 2) * 2);
  const durationMs = Math.max(1, Math.ceil(input.durationMs));
  const frameCount = Math.max(2, Math.ceil(durationMs * input.settings.fps / 1000));
  const colorRatio = Math.max(0.12, Math.min(1, input.settings.colors / 256));
  const ditherRatio = input.settings.dither === 'none' ? 0.82 : 1.08;
  const qualityRatio = 0.65 + input.settings.quality / 200;
  const rawEstimate = width * height * frameCount * 0.055 * colorRatio * ditherRatio * qualityRatio;
  const minBytes = Math.max(1024, Math.round(rawEstimate * 0.55));
  const maxBytes = Math.max(minBytes, Math.round(rawEstimate * 1.65));
  const violations: string[] = [];
  if (input.settings.width < 2 || input.settings.width > input.maxWidth) violations.push(`출력 너비는 2~${input.maxWidth}px 범위여야 합니다.`);
  if (!Number.isInteger(input.settings.fps) || input.settings.fps < 1 || input.settings.fps > 60) violations.push('FPS는 1~60의 정수여야 합니다.');
  if (!Number.isInteger(input.settings.colors) || input.settings.colors < 2 || input.settings.colors > 256) violations.push('색상 수는 2~256 범위여야 합니다.');
  if (!Number.isInteger(input.settings.loopCount) || input.settings.loopCount < 0 || input.settings.loopCount > GIF_LOOP_COUNT_MAX) {
    violations.push(`반복 횟수는 0~${GIF_LOOP_COUNT_MAX}의 정수여야 합니다.`);
  }
  if (durationMs > input.maxDurationMs) violations.push(`출력 길이는 ${(input.maxDurationMs / 1000).toFixed(0)}초 이하여야 합니다.`);
  if (frameCount > input.maxFrames) violations.push(`예상 프레임 수는 ${input.maxFrames}개 이하여야 합니다.`);
  if (input.maxOutputPixels && width * height > input.maxOutputPixels) violations.push('출력 픽셀 수가 처리 한도를 초과합니다.');
  return { width, height, durationMs, frameCount, minBytes, maxBytes, violations };
}

export function estimateVideoGifOutput(input: Omit<Parameters<typeof estimateGifOutput>[0], 'durationMs'> & {
  segmentMs: number;
  speed: number;
  pingPong: boolean;
  holdFirstMs: number;
  holdLastMs: number;
}) {
  const motionDurationMs = (input.segmentMs / input.speed) * (input.pingPong ? 2 : 1);
  const durationMs = Math.ceil(motionDurationMs + input.holdFirstMs + input.holdLastMs);
  const base = estimateGifOutput({ ...input, durationMs });
  const frameCount = Math.ceil(motionDurationMs * input.settings.fps / 1000)
    + Math.ceil(input.holdFirstMs * input.settings.fps / 1000)
    + Math.ceil(input.holdLastMs * input.settings.fps / 1000);
  const violations = base.violations.filter(message => !message.startsWith('예상 프레임 수'));
  if (frameCount > input.maxFrames) violations.push(`예상 프레임 수는 ${input.maxFrames}개 이하여야 합니다.`);
  return { ...base, frameCount, violations };
}

export function formatByteSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;
}
