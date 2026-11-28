const fs = require('fs/promises');
const { spawn } = require('child_process');
const { resolveFfmpeg } = require('./ffmpegResolver.cjs');

function seconds(ms) { return (ms / 1000).toFixed(3); }

async function createVideoFramePng({ inputPath, outputPath, timeMs, options, signal }) {
  const resolved = await resolveFfmpeg();
  const filters = [];
  if (options.crop) filters.push(`crop=${options.crop.w}:${options.crop.h}:${options.crop.x}:${options.crop.y}`);
  filters.push(`scale=${options.width}:-2:flags=lanczos`);
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', seconds(timeMs), '-i', inputPath, '-an', '-frames:v', '1', '-vf', filters.join(','), outputPath];
  await new Promise((resolve, reject) => {
    const child = spawn(resolved.command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const abort = () => { child.kill('SIGKILL'); reject(Object.assign(new Error('PNG 프레임 저장을 취소했습니다.'), { code: 'ABORT_ERR' })); };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1000); });
    child.once('error', reject);
    child.once('close', code => { signal?.removeEventListener('abort', abort); code === 0 ? resolve() : reject(new Error(`FFmpeg PNG 프레임 생성에 실패했습니다(code ${code}). ${stderr}`)); });
  });
  const data = await fs.readFile(outputPath);
  if (data.length < 24 || data.subarray(1, 4).toString('ascii') !== 'PNG') throw new Error('생성된 파일이 올바른 PNG가 아닙니다.');
  return { path: outputPath, bytes: data.length, width: options.width, height: options.outputHeight };
}

module.exports = { createVideoFramePng };
