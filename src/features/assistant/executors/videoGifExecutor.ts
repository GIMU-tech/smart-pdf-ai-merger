import {
  exportVideoGifInMemory,
  type VideoGifClientOptions,
  type VideoGifExportResult,
  type VideoGifOptions,
} from '../../gif-studio/video/videoGifClient';
import type { CapabilityExecutor, WorkflowArtifact } from '../core/capabilityTypes';

export type VideoGifExporter = (
  file: File,
  options: VideoGifOptions,
  client: VideoGifClientOptions,
) => Promise<VideoGifExportResult>;

function sourceFile(artifact: WorkflowArtifact): File {
  if (!artifact.blob) throw new Error(`영상 artifact에 Blob이 없습니다: ${artifact.id}`);
  return new File([artifact.blob], artifact.name, { type: artifact.mimeType || artifact.blob.type });
}

function finiteInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

export function createVideoToGifExecutor(
  exporter: VideoGifExporter = exportVideoGifInMemory,
): CapabilityExecutor {
  return async (input, context) => {
    const startSeconds = input.parameters.startSeconds;
    const endSeconds = input.parameters.endSeconds;
    if (typeof startSeconds !== 'number' || typeof endSeconds !== 'number' || endSeconds <= startSeconds) {
      throw new Error('유효한 startSeconds와 endSeconds가 필요합니다.');
    }
    const source = input.artifacts[0];
    if (!source) throw new Error('변환할 영상 artifact가 없습니다.');
    const file = sourceFile(source);
    const options: VideoGifOptions = {
      startMs: Math.round(startSeconds * 1000),
      endMs: Math.round(endSeconds * 1000),
      crop: null,
      width: finiteInteger(input.parameters.width, 860, 2, 1600),
      fps: finiteInteger(input.parameters.fps, 15, 1, 60),
      speed: 1,
      reverse: false,
      pingPong: false,
      holdFirstMs: 0,
      holdLastMs: 0,
      loopCount: input.parameters.loop === false ? 1 : 0,
      colors: 128,
      quality: 80,
      dither: 'sierra2_4a',
    };
    context.reportProgress({ completed: 0, total: 100, message: '영상 GIF 변환 준비 중' });
    const result = await exporter(file, options, {
      signal: context.signal,
      onProgress: progress => {
        const completed = Math.round((progress.phase === 'palette'
          ? progress.progress * 20
          : 20 + progress.progress * 80));
        context.reportProgress({
          completed,
          total: 100,
          message: progress.phase === 'palette' ? '색상 팔레트 분석 중' : 'GIF 인코딩 중',
        });
      },
    });
    const artifact: WorkflowArtifact = {
      id: crypto.randomUUID(),
      kind: 'file',
      name: result.fileName,
      mimeType: 'image/gif',
      size: result.blob.size,
      blob: result.blob,
      metadata: {
        operation: 'video.toGif',
        sourceFile: source.name,
        startSeconds,
        endSeconds,
        width: result.width,
        height: result.height,
        frameCount: result.frameCount,
        durationMs: result.durationMs,
        loopCount: options.loopCount,
      },
      createdAt: Date.now(),
    };
    context.reportProgress({ completed: 100, total: 100, message: '영상 GIF 변환 완료' });
    return { artifacts: [artifact] };
  };
}
