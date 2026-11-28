const crypto = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { probeVideo } = require('./videoProbe.cjs');
const { VIDEO_GIF_LIMITS, validateVideoGifPayload } = require('./videoGifPayload.cjs');
const { runVideoGifWorker } = require('./videoGifWorkerClient.cjs');
const { createVideoFramePng } = require('./videoFramePng.cjs');
const { readGifMetadata } = require('./gifMetadata.cjs');

function createElectronVideoGifHandlers({ showOpenDialog, showSaveDialog, workerPath, tempRoot = os.tmpdir() }) {
  const selectedPaths = new Set();
  const previewPaths = new Map();
  const activeJobs = new Map();

  function createPreviewUrl(canonical) {
    const token = crypto.randomBytes(24).toString('base64url');
    previewPaths.set(token, canonical);
    if (previewPaths.size > 128) previewPaths.delete(previewPaths.keys().next().value);
    return `gani-video://preview/${token}`;
  }

  function resolvePreviewUrl(value) {
    const parsed = new URL(value);
    const token = parsed.pathname.replace(/^\//, '');
    if (parsed.protocol !== 'gani-video:' || parsed.hostname !== 'preview' || !/^[A-Za-z0-9_-]{20,80}$/.test(token)) {
      throw new Error('영상 미리보기 URL이 올바르지 않습니다.');
    }
    const filePath = previewPaths.get(token);
    if (!filePath) throw new Error('영상 미리보기 권한이 없습니다.');
    return filePath;
  }

  async function canonicalSelectedPath(filePath) {
    if (typeof filePath !== 'string') throw new Error('영상 경로가 올바르지 않습니다.');
    const canonical = await fs.realpath(filePath);
    if (!selectedPaths.has(canonical)) throw new Error('파일 선택 창에서 선택한 영상만 사용할 수 있습니다.');
    const stat = await fs.stat(canonical);
    if (!stat.isFile() || stat.size < 1 || stat.size > VIDEO_GIF_LIMITS.maxInputBytes) {
      throw new Error('선택한 영상 파일이 없거나 500MB 제한을 초과합니다.');
    }
    return { canonical, stat };
  }

  async function select() {
    const result = await showOpenDialog({
      title: 'GIF로 변환할 영상 선택',
      buttonLabel: '영상 선택',
      properties: ['openFile'],
      filters: [{ name: '영상 파일', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mpeg', 'mpg'] }],
    });
    if (result.canceled || !result.filePaths?.[0]) return { success: true, canceled: true, path: null };
    const canonical = await fs.realpath(result.filePaths[0]);
    const stat = await fs.stat(canonical);
    if (!stat.isFile() || stat.size < 1 || stat.size > VIDEO_GIF_LIMITS.maxInputBytes) {
      throw new Error('영상 파일은 500MB 이하의 일반 파일이어야 합니다.');
    }
    const probe = await probeVideo(canonical);
    selectedPaths.add(canonical);
    return { success: true, canceled: false, path: canonical, previewUrl: createPreviewUrl(canonical), fileSize: stat.size, probe };
  }

  async function probe(_event, filePath) {
    try {
      const { canonical, stat } = await canonicalSelectedPath(filePath);
      return { success: true, path: canonical, fileSize: stat.size, probe: await probeVideo(canonical) };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function exportGif(event, payload) {
    let tempDir;
    let jobKey;
    try {
      if (!payload || typeof payload !== 'object') throw new Error('영상 GIF 요청이 올바르지 않습니다.');
      const { canonical, stat } = await canonicalSelectedPath(payload.filePath);
      const videoInfo = await probeVideo(canonical);
      const validated = validateVideoGifPayload({
        filePath: canonical,
        fileSize: stat.size,
        suggestedName: payload.suggestedName,
        options: payload.options,
      }, videoInfo);
      const dialogResult = await showSaveDialog({
        title: '영상 GIF 저장',
        defaultPath: validated.suggestedName,
        buttonLabel: 'GIF 저장',
        filters: [{ name: 'GIF 이미지', extensions: ['gif'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (dialogResult.canceled || !dialogResult.filePath) return { success: true, canceled: true, path: null };

      const savePath = dialogResult.filePath.toLowerCase().endsWith('.gif')
        ? dialogResult.filePath
        : `${dialogResult.filePath}.gif`;
      tempDir = await fs.mkdtemp(path.join(tempRoot, 'electron-video-gif-'));
      const tempOutput = path.join(tempDir, `video-${crypto.randomUUID()}.gif`);
      const jobId = typeof payload.jobId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(payload.jobId)
        ? payload.jobId
        : crypto.randomUUID();
      jobKey = `${event.sender.id}:${jobId}`;
      const running = runVideoGifWorker(workerPath, {
        inputPath: canonical,
        outputPath: tempOutput,
        options: validated.options,
      }, {
        onProgress: progress => {
          if (!event.sender.isDestroyed?.()) {
            event.sender.send('video-gif-progress', {
              jobId,
              phase: progress.phase,
              progress: progress.progress,
              encodedMs: progress.encodedMs,
            });
          }
        },
      });
      activeJobs.set(jobKey, running);
      const onDestroyed = () => running.cancel();
      event.sender.once('destroyed', onDestroyed);
      try {
        await running.promise;
      } finally {
        event.sender.removeListener('destroyed', onDestroyed);
        activeJobs.delete(jobKey);
      }
      await fs.copyFile(tempOutput, savePath);
      const metadata = await readGifMetadata(savePath);
      return {
        success: true,
        canceled: false,
        jobId,
        path: savePath,
        ...metadata,
      };
    } catch (error) {
      return {
        success: false,
        canceled: error?.code === 'ABORT_ERR',
        path: null,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (jobKey) activeJobs.delete(jobKey);
      if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function framePng(_event, payload) {
    let tempDir;
    try {
      const { canonical, stat } = await canonicalSelectedPath(payload?.filePath);
      const videoInfo = await probeVideo(canonical);
      const validated = validateVideoGifPayload({ filePath: canonical, fileSize: stat.size, suggestedName: 'frame.gif', options: payload?.options }, videoInfo);
      const timeMs = Number(payload?.timeMs);
      if (!Number.isInteger(timeMs) || timeMs < validated.options.startMs || timeMs > validated.options.endMs) throw new Error('대표 프레임 시간이 선택 구간을 벗어났습니다.');
      const dialogResult = await showSaveDialog({ title: '대표 프레임 PNG 저장', defaultPath: String(payload?.suggestedName || 'frame.png'), buttonLabel: 'PNG 저장', filters: [{ name: 'PNG 이미지', extensions: ['png'] }], properties: ['createDirectory', 'showOverwriteConfirmation'] });
      if (dialogResult.canceled || !dialogResult.filePath) return { success: true, canceled: true, path: null };
      const savePath = dialogResult.filePath.toLowerCase().endsWith('.png') ? dialogResult.filePath : `${dialogResult.filePath}.png`;
      tempDir = await fs.mkdtemp(path.join(tempRoot, 'electron-video-frame-'));
      const tempOutput = path.join(tempDir, `frame-${crypto.randomUUID()}.png`);
      const result = await createVideoFramePng({ inputPath: canonical, outputPath: tempOutput, timeMs, options: validated.options });
      await fs.copyFile(tempOutput, savePath);
      return { success: true, canceled: false, path: savePath, bytes: result.bytes, width: result.width, height: result.height };
    } catch (error) {
      return { success: false, canceled: error?.code === 'ABORT_ERR', path: null, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  function cancel(event, jobId) {
    if (typeof jobId !== 'string') return false;
    const running = activeJobs.get(`${event.sender.id}:${jobId}`);
    if (!running) return false;
    running.cancel();
    return true;
  }

  return { cancel, exportGif, framePng, probe, resolvePreviewUrl, select };
}

module.exports = { createElectronVideoGifHandlers };
