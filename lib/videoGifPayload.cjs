const fs = require('fs');

const VIDEO_GIF_LIMITS = Object.freeze({
  maxInputBytes: 500 * 1024 * 1024,
  maxSegmentMs: 15_000,
  maxOutputDurationMs: 30_000,
  maxWidth: 1600,
  maxFrames: 180,
  maxSourcePixels: 100_000_000,
  maxOutputPixels: 4_000_000,
  maxHoldMs: 5000,
});

const DITHERS = new Set(['none', 'bayer', 'heckbert', 'floyd_steinberg', 'sierra2', 'sierra2_4a']);

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function objectValue(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} 형식이 올바르지 않습니다.`);
  return value;
}

function finiteNumber(value, label, { min, max, integer = false, defaultValue } = {}) {
  const actual = value === undefined ? defaultValue : value;
  if (typeof actual !== 'number' || !Number.isFinite(actual) || (integer && !Number.isInteger(actual))) {
    fail(`${label} 값이 올바르지 않습니다.`);
  }
  if ((min !== undefined && actual < min) || (max !== undefined && actual > max)) {
    fail(`${label} 값은 ${min ?? '-∞'}~${max ?? '∞'} 범위여야 합니다.`);
  }
  return actual;
}

function booleanValue(value, label, defaultValue = false) {
  const actual = value === undefined ? defaultValue : value;
  if (typeof actual !== 'boolean') fail(`${label} 값은 boolean이어야 합니다.`);
  return actual;
}

function evenFloor(value) {
  return Math.floor(value / 2) * 2;
}

function sanitizeGifName(value) {
  const safe = typeof value === 'string'
    ? value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 120)
    : '';
  if (!safe) return 'video.gif';
  return safe.toLowerCase().endsWith('.gif') ? safe : `${safe}.gif`;
}

function validateFile(filePath, fileSize) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\u0000')) fail('영상 파일 경로가 올바르지 않습니다.');
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    fail('선택한 영상 파일을 찾을 수 없습니다.', 404);
  }
  if (!stat.isFile()) fail('선택 경로가 파일이 아닙니다.');
  const bytes = fileSize === undefined ? stat.size : fileSize;
  if (!Number.isInteger(bytes) || bytes < 1 || bytes !== stat.size) fail('영상 파일 크기를 확인할 수 없습니다.');
  if (bytes > VIDEO_GIF_LIMITS.maxInputBytes) fail('영상 파일은 500MB 이하여야 합니다.', 413);
  return bytes;
}

function validateVideoGifPayload(payload, probe) {
  objectValue(payload, '영상 GIF 요청');
  objectValue(probe, '영상 분석 결과');
  const fileSize = validateFile(payload.filePath, payload.fileSize);
  if (!Number.isInteger(probe.durationMs) || probe.durationMs < 1
    || !Number.isInteger(probe.width) || probe.width < 1
    || !Number.isInteger(probe.height) || probe.height < 1) {
    fail('영상 분석 결과에 유효한 길이와 크기가 없습니다.');
  }
  if (probe.width * probe.height > VIDEO_GIF_LIMITS.maxSourcePixels) fail('영상 해상도가 처리 제한을 초과합니다.', 413);

  const options = objectValue(payload.options || {}, '영상 GIF 옵션');
  const startMs = finiteNumber(options.startMs, '시작 시간', { min: 0, max: probe.durationMs - 1, integer: true, defaultValue: 0 });
  const endMs = finiteNumber(options.endMs, '종료 시간', {
    min: startMs + 1,
    max: probe.durationMs,
    integer: true,
    defaultValue: Math.min(probe.durationMs, startMs + 3000),
  });
  const segmentMs = endMs - startMs;
  if (segmentMs > VIDEO_GIF_LIMITS.maxSegmentMs) fail('선택 구간은 15초 이하여야 합니다.');

  let crop = null;
  if (options.crop !== undefined && options.crop !== null) {
    const rawCrop = objectValue(options.crop, '자르기 옵션');
    const x = finiteNumber(rawCrop.x, '자르기 x', { min: 0, max: probe.width - 1, integer: true });
    const y = finiteNumber(rawCrop.y, '자르기 y', { min: 0, max: probe.height - 1, integer: true });
    const w = finiteNumber(rawCrop.w, '자르기 너비', { min: 2, max: probe.width - x, integer: true });
    const h = finiteNumber(rawCrop.h, '자르기 높이', { min: 2, max: probe.height - y, integer: true });
    crop = { x: evenFloor(x), y: evenFloor(y), w: evenFloor(w), h: evenFloor(h) };
    crop.w = Math.min(crop.w, evenFloor(probe.width - crop.x));
    crop.h = Math.min(crop.h, evenFloor(probe.height - crop.y));
    if (crop.w < 2 || crop.h < 2) fail('짝수 보정 후 자르기 영역이 너무 작습니다.');
  }
  const sourceWidth = crop?.w || probe.width;
  const sourceHeight = crop?.h || probe.height;
  const requestedWidth = finiteNumber(options.width, '출력 너비', {
    min: 2,
    max: VIDEO_GIF_LIMITS.maxWidth,
    integer: true,
    defaultValue: Math.min(sourceWidth, 860),
  });
  const width = Math.max(2, evenFloor(requestedWidth));
  const outputHeight = Math.max(2, evenFloor((sourceHeight * width) / sourceWidth));
  if (width * outputHeight > VIDEO_GIF_LIMITS.maxOutputPixels) fail('GIF 출력 픽셀 수가 제한을 초과합니다.');

  const fps = finiteNumber(options.fps, 'FPS', { min: 1, max: 60, integer: true, defaultValue: 15 });
  const speed = finiteNumber(options.speed, '재생 속도', { min: 0.25, max: 4, defaultValue: 1 });
  const reverse = booleanValue(options.reverse, '역재생', false);
  const pingPong = booleanValue(options.pingPong, '핑퐁', false);
  const holdFirstMs = finiteNumber(options.holdFirstMs, '첫 프레임 유지', { min: 0, max: VIDEO_GIF_LIMITS.maxHoldMs, integer: true, defaultValue: 0 });
  const holdLastMs = finiteNumber(options.holdLastMs, '마지막 프레임 유지', { min: 0, max: VIDEO_GIF_LIMITS.maxHoldMs, integer: true, defaultValue: 0 });
  const loopCount = finiteNumber(options.loopCount, '반복 횟수', { min: 0, max: 65535, integer: true, defaultValue: 0 });
  const colors = finiteNumber(options.colors, '색상 수', { min: 2, max: 256, integer: true, defaultValue: 256 });
  const quality = finiteNumber(options.quality, '품질', { min: 1, max: 100, integer: true, defaultValue: 90 });
  const dither = options.dither === undefined ? 'sierra2_4a' : options.dither;
  if (typeof dither !== 'string' || !DITHERS.has(dither)) fail('지원하지 않는 디더링 방식입니다.');

  const motionDurationMs = (segmentMs / speed) * (pingPong ? 2 : 1);
  const outputDurationMs = Math.ceil(motionDurationMs + holdFirstMs + holdLastMs);
  const estimatedFrames = Math.ceil((motionDurationMs * fps) / 1000)
    + Math.ceil((holdFirstMs * fps) / 1000)
    + Math.ceil((holdLastMs * fps) / 1000);
  if (outputDurationMs > VIDEO_GIF_LIMITS.maxOutputDurationMs) fail('효과 적용 후 GIF 길이는 30초 이하여야 합니다.');
  if (estimatedFrames > VIDEO_GIF_LIMITS.maxFrames) fail(`예상 프레임 수는 ${VIDEO_GIF_LIMITS.maxFrames}개 이하여야 합니다.`);

  return {
    filePath: payload.filePath,
    fileSize,
    suggestedName: sanitizeGifName(payload.suggestedName),
    probe,
    options: {
      startMs,
      endMs,
      segmentMs,
      crop,
      width,
      outputHeight,
      fps,
      speed,
      reverse,
      pingPong,
      holdFirstMs,
      holdLastMs,
      loopCount,
      colors,
      dither,
      quality,
      outputDurationMs,
      estimatedFrames,
    },
  };
}

module.exports = { DITHERS, VIDEO_GIF_LIMITS, sanitizeGifName, validateVideoGifPayload };
