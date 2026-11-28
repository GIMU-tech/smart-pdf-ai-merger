const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const cache = new Map();

function unpackedElectronPath(candidate) {
  if (!candidate || typeof candidate !== 'string') return candidate;
  return candidate.includes(`${path.sep}app.asar${path.sep}`)
    ? candidate.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`)
    : candidate;
}

function bundledPath(kind) {
  try {
    const resolved = kind === 'ffmpeg'
      ? require('ffmpeg-static')
      : require('ffprobe-static').path;
    return unpackedElectronPath(resolved);
  } catch (_) {
    return null;
  }
}

function candidateList(kind) {
  const envName = kind === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH';
  return [
    process.env[envName] ? { command: process.env[envName], source: envName } : null,
    bundledPath(kind) ? { command: bundledPath(kind), source: 'npm-bundled' } : null,
    { command: kind, source: 'system' },
  ].filter(Boolean);
}

function verifyCommand(command, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (path.isAbsolute(command) && !fs.existsSync(command)) {
      reject(new Error(`실행 파일이 존재하지 않습니다: ${command}`));
      return;
    }

    const child = spawn(command, ['-version'], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`실행 파일 확인 시간이 초과되었습니다: ${command}`));
    }, timeoutMs);

    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0 && /ff(?:mpeg|probe) version/i.test(output)) resolve(output.split(/\r?\n/, 1)[0]);
      else reject(new Error(`실행 파일 확인에 실패했습니다(code ${code}): ${command}`));
    });
  });
}

async function resolveBinary(kind, { refresh = false } = {}) {
  if (!['ffmpeg', 'ffprobe'].includes(kind)) throw new Error(`지원하지 않는 바이너리입니다: ${kind}`);
  if (!refresh && cache.has(kind)) return cache.get(kind);

  const failures = [];
  for (const candidate of candidateList(kind)) {
    try {
      const version = await verifyCommand(candidate.command);
      const result = { ...candidate, version };
      cache.set(kind, result);
      return result;
    } catch (error) {
      failures.push(`${candidate.source}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`${kind} 실행 파일을 찾거나 실행할 수 없습니다. ${failures.join(' | ')}`);
}

async function resolveFfmpeg(options) {
  return resolveBinary('ffmpeg', options);
}

async function resolveFfprobe(options) {
  return resolveBinary('ffprobe', options);
}

module.exports = { candidateList, resolveBinary, resolveFfmpeg, resolveFfprobe, verifyCommand };
