const { parentPort, workerData } = require('worker_threads');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { createWorker, OEM, PSM } = require('tesseract.js');

const OCR_LANGUAGES = ['kor', 'eng', 'chi_sim'];
// Comparison is recall-first: an uncertain OCR line can still be useful when
// the reviewer also receives the matching visual crop, so do not discard it
// as aggressively as ordinary document OCR.
const MIN_LINE_CONFIDENCE = 30;
const TILE_SIZE = 2200;
const TILE_OVERLAP = 96;
const MAX_DIRECT_PIXELS = 16_000_000;
const MAX_TILES_PER_PAGE = 36;
const MAX_PRINT_COMPARISON_TILES_PER_PAGE = 72;

function postProcess(raw) {
  return String(raw || '')
    .replace(/\uFFFD/g, ' ')
    .replace(/[^\x20-\x7E\u3131-\u318E\uAC00-\uD7A3\u3400-\u9FFF\uFF00-\uFFEF]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeForDedupe(value) {
  return postProcess(value).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

function ensureCombinedLanguagePath() {
  const destination = path.join(os.tmpdir(), 'gani-flow-tessdata-v1');
  fs.mkdirSync(destination, { recursive: true });
  for (const language of OCR_LANGUAGES) {
    const dataPackage = require(`@tesseract.js-data/${language}`);
    const source = path.join(dataPackage.langPath, `${language}.traineddata.gz`);
    const target = path.join(destination, `${language}.traineddata.gz`);
    if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(source).size) {
      fs.copyFileSync(source, target);
    }
  }
  return destination;
}

function runGhostscriptPage(filePath, page, outputPath, dpi) {
  const args = ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=png16m', `-r${dpi}`, '-dUseCropBox'];
  if (workerData.gsLibPath) args.unshift(`-I${workerData.gsLibPath}`);
  args.push(`-dFirstPage=${page}`, `-dLastPage=${page}`, `-sOutputFile=${outputPath}`, filePath);
  return new Promise((resolve, reject) => {
    execFile(workerData.gsPath, args, { windowsHide: true, timeout: 180_000 }, error => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function extractLines(data, page, offsetX, offsetY, fullWidth, fullHeight, dpi) {
  const lines = [];
  for (const block of data?.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const text = postProcess(line.text);
        const confidence = Number(line.confidence);
        if (!text || !Number.isFinite(confidence) || confidence < MIN_LINE_CONFIDENCE || !line.bbox) continue;
        const x0 = Math.max(0, Number(line.bbox.x0) + offsetX);
        const y0 = Math.max(0, Number(line.bbox.y0) + offsetY);
        const x1 = Math.min(fullWidth, Number(line.bbox.x1) + offsetX);
        const y1 = Math.min(fullHeight, Number(line.bbox.y1) + offsetY);
        lines.push({
          id: `ocr_line_${crypto.createHash('sha1').update(`${page}|${text}|${x0}|${y0}|${x1}|${y1}`).digest('hex').slice(0, 16)}`,
          text,
          confidence: Math.round(confidence * 10) / 10,
          page,
          dpi,
          bbox: {
            x: x0 / fullWidth,
            y: y0 / fullHeight,
            width: Math.max(1, x1 - x0) / fullWidth,
            height: Math.max(1, y1 - y0) / fullHeight,
          },
        });
      }
    }
  }
  return lines;
}

function dedupeLines(lines) {
  const kept = new Map();
  for (const line of lines) {
    const key = `${normalizeForDedupe(line.text)}|${Math.round(line.bbox.x * 100)}|${Math.round(line.bbox.y * 100)}`;
    const current = kept.get(key);
    if (!current || line.confidence > current.confidence) kept.set(key, line);
  }
  return [...kept.values()].sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
}

async function recognizeImage(ocr, imagePath, page, offsetX, offsetY, fullWidth, fullHeight, dpi) {
  await ocr.setParameters({ user_defined_dpi: String(dpi) });
  const { data } = await ocr.recognize(imagePath, {}, { blocks: true });
  return extractLines(data, page, offsetX, offsetY, fullWidth, fullHeight, dpi);
}

async function recognizePage(ocr, filePath, page, tempDir, dpi) {
  const printComparison = workerData.mode === 'print-comparison';
  const candidates = [...new Set((printComparison
    ? [dpi, 420, 360, 300, 240, 200]
    : [dpi, 300, 240, 200, 180, 150]).filter(value => value <= dpi))];
  const maxTilesPerPage = printComparison ? MAX_PRINT_COMPARISON_TILES_PER_PAGE : MAX_TILES_PER_PAGE;
  let pagePath = '';
  let width = 0;
  let height = 0;
  let actualDpi = dpi;
  for (const candidate of candidates) {
    const candidatePath = path.join(tempDir, `page-${page}-${candidate}.png`);
    await runGhostscriptPage(filePath, page, candidatePath, candidate);
    const metadata = await sharp(candidatePath, { limitInputPixels: false }).metadata();
    const candidateWidth = Number(metadata.width);
    const candidateHeight = Number(metadata.height);
    if (!candidateWidth || !candidateHeight) {
      try { fs.unlinkSync(candidatePath); } catch (_) {}
      continue;
    }
    const step = TILE_SIZE - TILE_OVERLAP;
    const tileCount = Math.ceil(Math.max(1, candidateWidth - TILE_OVERLAP) / step)
      * Math.ceil(Math.max(1, candidateHeight - TILE_OVERLAP) / step);
    if (candidateWidth * candidateHeight <= MAX_DIRECT_PIXELS || tileCount <= maxTilesPerPage) {
      pagePath = candidatePath;
      width = candidateWidth;
      height = candidateHeight;
      actualDpi = candidate;
      break;
    }
    try { fs.unlinkSync(candidatePath); } catch (_) {}
  }
  if (!pagePath || !width || !height) throw new Error(`안전한 크기로 OCR 렌더링할 수 없습니다: ${page}페이지`);

  let lines = [];
  if (width * height <= MAX_DIRECT_PIXELS) {
    lines = await recognizeImage(ocr, pagePath, page, 0, 0, width, height, actualDpi);
  } else {
    const step = TILE_SIZE - TILE_OVERLAP;
    const xCount = Math.ceil(Math.max(1, width - TILE_OVERLAP) / step);
    const yCount = Math.ceil(Math.max(1, height - TILE_OVERLAP) / step);
    if (xCount * yCount > maxTilesPerPage) throw new Error(`OCR 페이지가 너무 큽니다: ${width}x${height}`);
    for (let ty = 0; ty < yCount; ty += 1) {
      for (let tx = 0; tx < xCount; tx += 1) {
        const left = Math.min(tx * step, Math.max(0, width - 1));
        const top = Math.min(ty * step, Math.max(0, height - 1));
        const tileWidth = Math.min(TILE_SIZE, width - left);
        const tileHeight = Math.min(TILE_SIZE, height - top);
        if (tileWidth < 32 || tileHeight < 32) continue;
        const tilePath = path.join(tempDir, `page-${page}-tile-${tx}-${ty}.png`);
        let tilePipeline = sharp(pagePath, { limitInputPixels: false }).extract({ left, top, width: tileWidth, height: tileHeight });
        if (printComparison) tilePipeline = tilePipeline.grayscale().normalize().sharpen();
        await tilePipeline.png().toFile(tilePath);
        try {
          lines.push(...await recognizeImage(ocr, tilePath, page, left, top, width, height, actualDpi));
        } finally {
          try { fs.unlinkSync(tilePath); } catch (_) {}
        }
      }
    }
  }
  try { fs.unlinkSync(pagePath); } catch (_) {}
  const deduped = dedupeLines(lines);
  const averageConfidence = deduped.length
    ? deduped.reduce((sum, line) => sum + line.confidence, 0) / deduped.length
    : 0;
  return {
    page,
    text: deduped.map(line => line.text).join('\n'),
    confidence: Math.round(averageConfidence * 10) / 10,
    dpi: actualDpi,
    width,
    height,
    lines: deduped,
  };
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gani-flow-preflight-ocr-'));
  let ocr = null;
  try {
    const langPath = ensureCombinedLanguagePath();
    ocr = await createWorker(OCR_LANGUAGES.join('+'), OEM.LSTM_ONLY, {
      langPath,
      cachePath: langPath,
      gzip: true,
      logger: message => {
        if (typeof message.progress === 'number') parentPort.postMessage({ type: 'progress', phase: message.status, progress: message.progress });
      },
    });
    await ocr.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: '1',
      user_defined_dpi: String(workerData.dpi),
    });
    const pages = [];
    for (let index = 0; index < workerData.pages.length; index += 1) {
      const page = workerData.pages[index];
      parentPort.postMessage({ type: 'progress', phase: 'page', page, completed: index, total: workerData.pages.length });
      pages.push(await recognizePage(ocr, workerData.filePath, page, tempDir, workerData.dpi));
    }
    parentPort.postMessage({
      type: 'result',
      result: {
        engine: 'tesseract-local',
        languages: OCR_LANGUAGES,
        pages,
      },
    });
  } catch (error) {
    parentPort.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) });
  } finally {
    try { await ocr?.terminate(); } catch (_) {}
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
  }
}

void main();
