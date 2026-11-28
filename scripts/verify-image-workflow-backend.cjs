const { spawn } = require('node:child_process');
const path = require('node:path');
const JSZip = require('jszip');
const sharp = require('sharp');

const rootDir = path.resolve(__dirname, '..');
const baseUrl = 'http://127.0.0.1:8080';

async function healthIsReady() {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) });
    return response.ok;
  } catch (_) {
    return false;
  }
}

async function waitForHealth(server, stderr) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await healthIsReady()) return;
    if (server.exitCode !== null) {
      throw new Error(`API 서버가 준비 전에 종료되었습니다.\n${stderr.join('')}`);
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`API 서버가 15초 안에 준비되지 않았습니다.\n${stderr.join('')}`);
}

async function callImageProcess(operation, files, options) {
  const form = new FormData();
  form.append('operation', operation);
  form.append('options', JSON.stringify(options));
  files.forEach((file, index) => {
    form.append('files', new Blob([file.bytes], { type: 'image/png' }), file.name || `input-${index}.png`);
  });
  const response = await fetch(`${baseUrl}/image-process`, { method: 'POST', body: form });
  if (!response.ok) throw new Error(`${operation} HTTP ${response.status}: ${await response.text()}`);

  const zip = await JSZip.loadAsync(new Uint8Array(await response.arrayBuffer()));
  const outputs = [];
  for (const [name, entry] of Object.entries(zip.files)) {
    if (!entry.dir && name !== 'manifest.json') {
      outputs.push({ name, bytes: await entry.async('uint8array') });
    }
  }
  return outputs;
}

async function main() {
  let server;
  const stderr = [];
  if (!(await healthIsReady())) {
    server = spawn(process.execPath, ['server.cjs'], {
      cwd: rootDir,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    server.stderr.on('data', chunk => stderr.push(chunk.toString()));
    await waitForHealth(server, stderr);
  }

  try {
    const first = await sharp({
      create: { width: 20, height: 10, channels: 4, background: '#ff0000' },
    }).png().toBuffer();
    const second = await sharp({
      create: { width: 12, height: 10, channels: 4, background: '#0000ff' },
    }).png().toBuffer();
    const resized = await callImageProcess('resize', [
      { name: 'a.png', bytes: first },
      { name: 'b.png', bytes: second },
    ], {
      mode: 'width', targetWidth: 16, outputFormat: 'png', quality: 92, preventUpscale: false,
    });
    if (resized.length !== 2) throw new Error(`resize 결과 수가 다릅니다: ${resized.length}`);

    const stitched = await callImageProcess('stitch', resized, {
      direction: 'vertical', matchPolicy: 'resize-to-target', targetWidth: 16,
      gap: 0, background: '#ffffff', outputFormat: 'png', quality: 92,
      tolerancePx: 0, groupByDimension: false,
    });
    if (stitched.length !== 1) throw new Error(`stitch 결과 수가 다릅니다: ${stitched.length}`);
    const metadata = await sharp(stitched[0].bytes).metadata();
    if (metadata.width !== 16 || metadata.height !== 21) {
      throw new Error(`최종 이미지 크기가 다릅니다: ${metadata.width}x${metadata.height}`);
    }
    console.log(`verify-image-workflow-backend: resize=${resized.length}, stitch=${stitched.length}, final=${metadata.width}x${metadata.height} ok`);
  } finally {
    if (server && server.exitCode === null) server.kill();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
