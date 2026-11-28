const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { resolveFfmpeg } = require('./ffmpegResolver.cjs');

function seconds(ms) {
  return (ms / 1000).toFixed(3);
}

function buildVideoFilterGraph(options, { palette = false } = {}) {
  const spatial = [
    `trim=start=0:end=${seconds(options.segmentMs)}`,
    'setpts=PTS-STARTPTS',
  ];
  if (options.crop) {
    spatial.push(`crop=${options.crop.w}:${options.crop.h}:${options.crop.x}:${options.crop.y}`);
  }
  spatial.push(`scale=${options.width}:-2:flags=lanczos`);
  if (options.reverse) spatial.push('reverse');

  const graph = [`[0:v]${spatial.join(',')}[prepared]`];
  let source = 'prepared';
  if (options.pingPong) {
    graph.push('[prepared]split=2[forward][reverseInput]');
    graph.push('[reverseInput]reverse[backward]');
    graph.push('[forward][backward]concat=n=2:v=1:a=0[motion]');
    source = 'motion';
  }

  const timing = [
    `setpts=PTS/${Number(options.speed).toFixed(4)}`,
    `fps=${options.fps}`,
  ];
  if (options.holdFirstMs || options.holdLastMs) {
    timing.push(`tpad=start_mode=clone:start_duration=${seconds(options.holdFirstMs)}:stop_mode=clone:stop_duration=${seconds(options.holdLastMs)}`);
  }
  graph.push(`[${source}]${timing.join(',')}[gifbase]`);

  if (palette) {
    const statsMode = options.quality >= 70 ? 'full' : 'diff';
    graph.push(`[gifbase]palettegen=max_colors=${options.colors}:reserve_transparent=0:stats_mode=${statsMode}[palette]`);
  }
  return graph.join(';');
}

function buildVideoGifCommands({ inputPath, outputPath, palettePath, options }) {
  const seekArgs = ['-ss', seconds(options.startMs), '-t', seconds(options.segmentMs), '-i', inputPath];
  const common = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  const paletteArgs = [
    ...common,
    ...seekArgs,
    '-an',
    '-filter_complex', buildVideoFilterGraph(options, { palette: true }),
    '-map', '[palette]',
    '-frames:v', '1',
    '-update', '1',
    palettePath,
  ];
  const dither = options.dither === 'none' ? 'none' : options.dither;
  const exportGraph = `${buildVideoFilterGraph(options)};[gifbase][1:v]paletteuse=dither=${dither}:diff_mode=rectangle[gifout]`;
  const exportArgs = [
    ...common,
    ...seekArgs,
    '-i', palettePath,
    '-an',
    '-filter_complex', exportGraph,
    '-map', '[gifout]',
    // FFmpeg stores repeat count (-1 none, 0 infinite), while the app API uses
    // total play count (1 once, 2 twice) to match the existing GIF encoder.
    '-loop', String(options.loopCount === 0 ? 0 : (options.loopCount === 1 ? -1 : options.loopCount - 1)),
    '-progress', 'pipe:1',
    '-nostats',
    outputPath,
  ];
  return { paletteArgs, exportArgs, paletteGraph: buildVideoFilterGraph(options, { palette: true }), exportGraph };
}

function runFfmpeg(command, args, { signal, onProgress, durationMs, phase } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let progressBuffer = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish(reject, Object.assign(new Error('영상 GIF 변환이 취소되었습니다.'), { code: 'ABORT_ERR' }));
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
      if (stderr.length > 64 * 1024) stderr = stderr.slice(-64 * 1024);
    });
    child.stdout.on('data', chunk => {
      progressBuffer += chunk.toString();
      const lines = progressBuffer.split(/\r?\n/);
      progressBuffer = lines.pop() || '';
      for (const line of lines) {
        const match = line.match(/^out_time_(?:us|ms)=(\d+)$/);
        if (match && durationMs && onProgress) {
          const encodedMs = Number(match[1]) / 1000;
          onProgress({ phase, progress: Math.max(0, Math.min(1, encodedMs / durationMs)), encodedMs: Math.round(encodedMs) });
        }
      }
    });
    child.once('error', error => finish(reject, new Error(`FFmpeg를 실행할 수 없습니다: ${error.message}`)));
    child.once('close', code => {
      if (settled) return;
      if (code === 0) finish(resolve);
      else finish(reject, new Error(`FFmpeg 영상 GIF 변환에 실패했습니다(code ${code}). ${stderr.trim().slice(-500)}`));
    });
  });
}

async function assertGifFile(outputPath) {
  const handle = await fs.open(outputPath, 'r');
  try {
    const signature = Buffer.alloc(6);
    const { bytesRead } = await handle.read(signature, 0, 6, 0);
    const value = signature.toString('ascii');
    if (bytesRead !== 6 || (value !== 'GIF87a' && value !== 'GIF89a')) {
      throw new Error('FFmpeg 출력이 올바른 GIF 파일이 아닙니다.');
    }
  } finally {
    await handle.close();
  }
}

async function encodeVideoGif({ inputPath, outputPath, options, ffmpegPath, signal, onProgress }) {
  if (!inputPath || !outputPath || !options) throw new Error('영상 GIF 인코더 입력이 올바르지 않습니다.');
  const resolved = ffmpegPath ? { command: ffmpegPath } : await resolveFfmpeg();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-gif-palette-'));
  const palettePath = path.join(tempDir, 'palette.png');
  const commands = buildVideoGifCommands({ inputPath, outputPath, palettePath, options });
  try {
    onProgress?.({ phase: 'palette', progress: 0 });
    await runFfmpeg(resolved.command, commands.paletteArgs, { signal, phase: 'palette' });
    onProgress?.({ phase: 'palette', progress: 1 });
    await runFfmpeg(resolved.command, commands.exportArgs, {
      signal,
      phase: 'encode',
      durationMs: options.outputDurationMs,
      onProgress,
    });
    await assertGifFile(outputPath);
    onProgress?.({ phase: 'encode', progress: 1, encodedMs: options.outputDurationMs });
    return outputPath;
  } catch (error) {
    await fs.rm(outputPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { assertGifFile, buildVideoFilterGraph, buildVideoGifCommands, encodeVideoGif, runFfmpeg };
