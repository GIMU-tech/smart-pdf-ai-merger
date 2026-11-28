const fs = require('fs/promises');
const sharp = require('sharp');

async function readGifMetadata(filePath) {
  const [stat, metadata] = await Promise.all([fs.stat(filePath), sharp(filePath, { animated: true }).metadata()]);
  if (metadata.format !== 'gif' || !metadata.width || !(metadata.pageHeight || metadata.height)) throw new Error('생성된 GIF 메타데이터를 확인할 수 없습니다.');
  const delays = Array.isArray(metadata.delay) ? metadata.delay : [];
  return { bytes: stat.size, width: metadata.width, height: metadata.pageHeight || metadata.height, frameCount: metadata.pages || 1, durationMs: delays.reduce((sum, delay) => sum + delay, 0) };
}

module.exports = { readGifMetadata };
