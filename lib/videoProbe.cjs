const { spawn } = require('child_process');
const { resolveFfprobe } = require('./ffmpegResolver.cjs');

function parseRatio(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
  if (!match) {
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
  }
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  return Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0
    ? numerator / denominator
    : null;
}

function finitePositive(...values) {
  for (const value of values) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
  }
  return null;
}

function normalizeRotation(stream) {
  const sideRotation = stream.side_data_list
    ?.map(item => Number(item.rotation))
    .find(Number.isFinite);
  const tagRotation = Number(stream.tags?.rotate);
  const raw = Number.isFinite(sideRotation) ? sideRotation : (Number.isFinite(tagRotation) ? tagRotation : 0);
  return ((Math.round(raw) % 360) + 360) % 360;
}

function normalizeVideoProbe(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.streams)) {
    throw new Error('영상 분석 결과 형식이 올바르지 않습니다. 파일이 손상되었을 수 있습니다.');
  }
  const stream = raw.streams.find(item => item?.codec_type === 'video' && !item.disposition?.attached_pic);
  if (!stream) throw new Error('업로드한 파일에서 재생 가능한 비디오 스트림을 찾지 못했습니다.');

  const width = Number(stream.width);
  const height = Number(stream.height);
  const durationSeconds = finitePositive(stream.duration, raw.format?.duration);
  const fps = parseRatio(stream.avg_frame_rate) || parseRatio(stream.r_frame_rate);
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1 || !durationSeconds) {
    throw new Error('영상 크기 또는 재생 시간을 확인할 수 없습니다. 파일이 손상되었을 수 있습니다.');
  }

  const rotation = normalizeRotation(stream);
  const rotated = rotation === 90 || rotation === 270;
  return {
    durationMs: Math.round(durationSeconds * 1000),
    width: rotated ? height : width,
    height: rotated ? width : height,
    codedWidth: width,
    codedHeight: height,
    fps: fps ? Number(fps.toFixed(3)) : null,
    codec: String(stream.codec_name || stream.codec_long_name || 'unknown'),
    pixelFormat: stream.pix_fmt ? String(stream.pix_fmt) : null,
    rotation,
    bitRate: finitePositive(stream.bit_rate, raw.format?.bit_rate),
    frameCount: Number.isFinite(Number(stream.nb_frames)) ? Number(stream.nb_frames) : null,
    format: raw.format?.format_name ? String(raw.format.format_name) : null,
  };
}

async function probeVideo(filePath, { signal, ffprobePath } = {}) {
  const resolved = ffprobePath ? { command: ffprobePath } : await resolveFfprobe();
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', filePath];
    const child = spawn(resolved.command, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish(reject, Object.assign(new Error('영상 분석이 취소되었습니다.'), { code: 'ABORT_ERR' }));
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', chunk => {
      stdout += chunk.toString();
      if (stdout.length > 5 * 1024 * 1024) onAbort();
    });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.once('error', error => finish(reject, new Error(`영상 분석기를 실행할 수 없습니다: ${error.message}`)));
    child.once('close', code => {
      if (settled) return;
      if (code !== 0) {
        finish(reject, new Error(`영상을 분석할 수 없습니다. 파일이 손상되었거나 지원하지 않는 형식입니다.${stderr ? ` (${stderr.trim().slice(0, 180)})` : ''}`));
        return;
      }
      try {
        finish(resolve, normalizeVideoProbe(JSON.parse(stdout)));
      } catch (error) {
        finish(reject, error);
      }
    });
  });
}

module.exports = { normalizeVideoProbe, parseRatio, probeVideo };
