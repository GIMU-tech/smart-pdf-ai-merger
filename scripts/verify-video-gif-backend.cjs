const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');
const { resolveFfmpeg, resolveFfprobe } = require('../lib/ffmpegResolver.cjs');
const { normalizeVideoProbe, probeVideo } = require('../lib/videoProbe.cjs');
const { VIDEO_GIF_LIMITS, validateVideoGifPayload } = require('../lib/videoGifPayload.cjs');
const { buildVideoGifCommands, encodeVideoGif, runFfmpeg } = require('../lib/videoGifEncoder.cjs');
const { createElectronVideoGifHandlers } = require('../lib/electronVideoGif.cjs');

async function waitForHealth(port) {
  let lastError;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw lastError || new Error('검증 서버가 시작되지 않았습니다.');
}

async function verifyWebRoutes(inputPath, tempDir) {
  const port = 39000 + Math.floor(Math.random() * 1000);
  const server = spawn(process.execPath, ['server.cjs'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port) },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverError = '';
  server.stderr.on('data', chunk => { serverError += chunk.toString(); });
  try {
    await waitForHealth(port);
    const bytes = await fs.readFile(inputPath);
    const infoForm = new FormData();
    infoForm.append('video', new Blob([bytes], { type: 'application/pdf' }), 'not-really-a-video.pdf');
    const infoResponse = await fetch(`http://127.0.0.1:${port}/video-info`, { method: 'POST', body: infoForm });
    if (!infoResponse.ok) throw new Error(`video-info ${infoResponse.status}: ${await infoResponse.text()}`);
    const info = await infoResponse.json();
    assert.equal(info.success, true);
    assert.equal(info.probe.codec, 'mpeg4');

    const exportForm = new FormData();
    const jobId = 'verify_web_progress_1234567890';
    exportForm.append('video', new Blob([bytes], { type: 'application/octet-stream' }), 'spoofed.bin');
    exportForm.append('suggestedName', '검증 영상.gif');
    exportForm.append('options', JSON.stringify({ jobId, startMs: 100, endMs: 700, width: 120, fps: 10, colors: 64, quality: 80 }));
    const exportResponse = await fetch(`http://127.0.0.1:${port}/video-gif-export`, { method: 'POST', body: exportForm });
    if (!exportResponse.ok) throw new Error(`video-gif-export ${exportResponse.status}: ${await exportResponse.text()}`);
    assert.match(exportResponse.headers.get('content-type') || '', /image\/gif/);
    assert.match(exportResponse.headers.get('content-disposition') || '', /filename\*=UTF-8''/);
    assert.equal(exportResponse.headers.get('x-video-gif-width'), '120');
    assert.equal(exportResponse.headers.get('x-video-gif-height'), '90');
    assert.ok(Number(exportResponse.headers.get('x-video-gif-frames')) > 0);
    const output = Buffer.from(await exportResponse.arrayBuffer());
    const webPath = path.join(tempDir, 'web.gif');
    await fs.writeFile(webPath, output);
    assert.equal((await sharp(webPath, { animated: true }).metadata()).format, 'gif');
    const progressResponse = await fetch(`http://127.0.0.1:${port}/video-gif-progress/${jobId}`);
    assert.equal(progressResponse.status, 200);
    const progress = await progressResponse.json();
    assert.equal(progress.success, true);
    assert.ok(['running', 'completed'].includes(progress.job.status));
    assert.equal(progress.job.jobId, jobId);
    assert.ok(progress.job.progress >= 0 && progress.job.progress <= 1);
    assert.equal(Object.hasOwn(progress.job, 'filePath'), false);
    const frameForm = new FormData();
    frameForm.append('video', new Blob([bytes], { type: 'application/octet-stream' }), 'frame-source.bin');
    frameForm.append('options', JSON.stringify({ startMs: 100, endMs: 700, width: 120, fps: 10, colors: 64, quality: 80 }));
    frameForm.append('timeMs', '100');
    const frameResponse = await fetch(`http://127.0.0.1:${port}/video-frame-png`, { method: 'POST', body: frameForm });
    if (!frameResponse.ok) throw new Error(`video-frame-png ${frameResponse.status}: ${await frameResponse.text()}`);
    assert.match(frameResponse.headers.get('content-type') || '', /image\/png/);
    assert.equal(frameResponse.headers.get('x-video-frame-width'), '120');
    const png = Buffer.from(await frameResponse.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG');
    return progress.job.status;
  } finally {
    const closed = new Promise(resolve => server.once('close', resolve));
    server.kill('SIGKILL');
    await closed;
    if (serverError && !/Video GIF export failed/.test(serverError)) process.stderr.write(serverError);
  }
}

async function main() {
  const ffmpeg = await resolveFfmpeg({ refresh: true });
  const ffprobe = await resolveFfprobe({ refresh: true });
  assert.match(ffmpeg.version, /ffmpeg version/i);
  assert.match(ffprobe.version, /ffprobe version/i);

  const fixture = normalizeVideoProbe({
    streams: [{
      codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080,
      avg_frame_rate: '30000/1001', duration: '2.5', tags: { rotate: '90' },
    }],
    format: { duration: '2.5', format_name: 'mov,mp4' },
  });
  assert.equal(fixture.durationMs, 2500);
  assert.equal(fixture.width, 1080);
  assert.equal(fixture.height, 1920);
  assert.equal(fixture.rotation, 90);
  assert.equal(fixture.fps, 29.97);
  assert.throws(() => normalizeVideoProbe({ streams: [], format: {} }), /비디오 스트림/);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-gif-verify-'));
  try {
    const inputPath = path.join(tempDir, 'synthetic.mp4');
    await runFfmpeg(ffmpeg.command, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=20:duration=2',
      '-an', '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', inputPath,
    ]);
    const stat = await fs.stat(inputPath);
    const actualProbe = await probeVideo(inputPath, { ffprobePath: ffprobe.command });
    assert.equal(actualProbe.width, 320);
    assert.equal(actualProbe.height, 240);
    assert.ok(actualProbe.durationMs >= 1900 && actualProbe.durationMs <= 2100);

    const validated = validateVideoGifPayload({
      filePath: inputPath,
      fileSize: stat.size,
      suggestedName: '../합성:test.gif',
      options: {
        startMs: 200,
        endMs: 1200,
        crop: { x: 3, y: 5, w: 301, h: 201 },
        width: 161,
        fps: 10,
        speed: 1,
        reverse: true,
        pingPong: false,
        holdFirstMs: 100,
        holdLastMs: 100,
        loopCount: 2,
        colors: 128,
        dither: 'sierra2_4a',
        quality: 90,
      },
    }, actualProbe);
    assert.deepEqual(validated.options.crop, { x: 2, y: 4, w: 300, h: 200 });
    assert.equal(validated.options.width, 160);
    assert.equal(validated.options.estimatedFrames, 12);
    assert.ok(!validated.suggestedName.includes('/') && !validated.suggestedName.includes(':'));

    assert.throws(() => validateVideoGifPayload({
      filePath: inputPath, fileSize: stat.size,
      options: { startMs: 0, endMs: 16000 },
    }, { ...actualProbe, durationMs: 20000 }), /15초/);
    assert.throws(() => validateVideoGifPayload({
      filePath: inputPath, fileSize: stat.size,
      options: { startMs: 0, endMs: 1000, width: '160;calc.exe' },
    }, actualProbe), /출력 너비/);
    assert.throws(() => validateVideoGifPayload({
      filePath: inputPath, fileSize: stat.size,
      options: { startMs: 0, endMs: 15000, fps: 60, pingPong: true },
    }, { ...actualProbe, durationMs: 15000 }), /180/);
    assert.equal(VIDEO_GIF_LIMITS.maxInputBytes, 500 * 1024 * 1024);

    const outputPath = path.join(tempDir, 'verified.gif');
    const commandPlan = buildVideoGifCommands({
      inputPath,
      outputPath,
      palettePath: path.join(tempDir, 'palette.png'),
      options: validated.options,
    });
    assert.ok(commandPlan.paletteArgs.includes('-filter_complex'));
    assert.ok(commandPlan.exportArgs.includes('-filter_complex'));
    assert.ok(!commandPlan.paletteGraph.includes(inputPath));
    assert.ok(!commandPlan.exportGraph.includes(validated.suggestedName));
    assert.ok(commandPlan.exportArgs.every(value => typeof value === 'string'));

    await encodeVideoGif({
      inputPath,
      outputPath,
      options: validated.options,
      ffmpegPath: ffmpeg.command,
    });
    const metadata = await sharp(outputPath, { animated: true }).metadata();
    const durationMs = Array.isArray(metadata.delay) ? metadata.delay.reduce((sum, value) => sum + value, 0) : 0;
    assert.equal(metadata.format, 'gif');
    assert.equal(metadata.width, 160);
    assert.equal(metadata.pageHeight || metadata.height, 106);
    assert.ok(metadata.pages >= 10 && metadata.pages <= 14, `unexpected frame count: ${metadata.pages}`);
    assert.ok(durationMs >= 1000 && durationMs <= 1400, `unexpected duration: ${durationMs}`);
    assert.equal(metadata.loop, 2);

    const electronOutput = path.join(tempDir, 'electron.gif');
    const electronPng = path.join(tempDir, 'electron-frame.png');
    const handlers = createElectronVideoGifHandlers({
      showOpenDialog: async () => ({ canceled: false, filePaths: [inputPath] }),
      showSaveDialog: async options => ({ canceled: false, filePath: String(options.title).includes('PNG') ? electronPng : electronOutput }),
      workerPath: path.join(__dirname, '..', 'workers', 'video-gif.worker.cjs'),
      tempRoot: tempDir,
    });
    const selected = await handlers.select();
    assert.equal(selected.success, true);
    assert.match(selected.previewUrl, /^gani-video:\/\/preview\/[A-Za-z0-9_-]{20,80}$/);
    assert.equal(handlers.resolvePreviewUrl(selected.previewUrl), inputPath);
    const electronProgress = [];
    const sender = {
      id: 7,
      once() {},
      removeListener() {},
      isDestroyed: () => false,
      send(channel, payload) { electronProgress.push({ channel, payload }); },
    };
    const electronResult = await handlers.exportGif({ sender }, {
      jobId: 'verify-job',
      filePath: selected.path,
      suggestedName: 'electron.gif',
      options: { startMs: 0, endMs: 600, width: 120, fps: 10, colors: 64, quality: 80 },
    });
    assert.equal(electronResult.success, true, electronResult.error);
    assert.equal((await sharp(electronOutput, { animated: true }).metadata()).format, 'gif');
    assert.ok(electronProgress.length > 0);
    assert.ok(electronProgress.every(item => item.channel === 'video-gif-progress'));
    assert.ok(electronProgress.every(item => item.payload.jobId === 'verify-job'));
    const electronFrame = await handlers.framePng({}, { filePath: selected.path, suggestedName: 'frame.png', timeMs: 0, options: { startMs: 0, endMs: 600, width: 120, fps: 10, colors: 64, quality: 80 } });
    assert.equal(electronFrame.success, true, electronFrame.error);
    assert.equal((await sharp(electronPng).metadata()).format, 'png');
    const remaining = await fs.readdir(tempDir);
    assert.ok(!remaining.some(name => name.startsWith('electron-video-gif-')));
    const webProgressStatus = await verifyWebRoutes(inputPath, tempDir);

    console.log(JSON.stringify({
      ffmpeg: ffmpeg.source,
      ffprobe: ffprobe.source,
      probe: actualProbe,
      gif: { width: metadata.width, height: metadata.pageHeight || metadata.height, frames: metadata.pages, durationMs, loop: metadata.loop },
      electron: { exported: electronResult.success, progressEvents: electronProgress.length, tempCleaned: true },
      web: { routes: true, progressStatus: webProgressStatus, mimeAndExtensionProbed: true },
      shell: false,
    }));
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
