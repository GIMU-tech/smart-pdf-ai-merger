import { createVideoGifJobId, type VideoCrop } from './videoGifModel';

export type VideoGifOptions = {
  startMs: number;
  endMs: number;
  crop?: VideoCrop | null;
  width?: number;
  fps?: number;
  speed?: number;
  reverse?: boolean;
  pingPong?: boolean;
  holdFirstMs?: number;
  holdLastMs?: number;
  loopCount?: number;
  colors?: number;
  quality?: number;
  dither?: string;
};

export type VideoGifProgress = {
  phase: 'palette' | 'encode';
  progress: number;
  encodedMs?: number;
};

export type VideoGifExportResult = {
  blob: Blob;
  fileName: string;
  width: number;
  height: number;
  frameCount: number;
  durationMs: number;
};

export type VideoGifFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type VideoGifClientOptions = {
  signal: AbortSignal;
  onProgress?: (progress: VideoGifProgress) => void;
  fetchImpl?: VideoGifFetch;
  baseUrl?: string;
  jobId?: string;
};

function apiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  if (window.electronAPI?.isElectron?.() || window.location.protocol === 'file:') return 'http://localhost:8080';
  return '';
}

function safeGifName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'video';
  return `${base}.gif`;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('작업을 취소했습니다.', 'AbortError');
}

function waitForPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(resolve, 250);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(abortError(signal));
    }, { once: true });
  });
}

async function pollProgress(
  url: string,
  signal: AbortSignal,
  fetchImpl: VideoGifFetch,
  onProgress?: (progress: VideoGifProgress) => void,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const response = await fetchImpl(url, { signal, cache: 'no-store' });
      if (response.ok) {
        const payload = await response.json() as {
          job?: { status?: string; phase?: VideoGifProgress['phase']; progress?: number; encodedMs?: number };
        };
        const job = payload.job;
        if (job?.phase && typeof job.progress === 'number') {
          onProgress?.({ phase: job.phase, progress: job.progress, encodedMs: job.encodedMs });
        }
        if (job?.status && ['completed', 'error', 'canceled'].includes(job.status)) return;
      }
    } catch (error) {
      if (signal.aborted) return;
    }
    try {
      await waitForPoll(signal);
    } catch {
      return;
    }
  }
}

export async function exportVideoGifInMemory(
  file: File,
  options: VideoGifOptions,
  client: VideoGifClientOptions,
): Promise<VideoGifExportResult> {
  if (client.signal.aborted) throw abortError(client.signal);
  const fetchImpl = client.fetchImpl ?? fetch;
  const baseUrl = client.baseUrl ?? apiBaseUrl();
  const jobId = client.jobId ?? createVideoGifJobId();
  const fileName = safeGifName(file.name);
  const form = new FormData();
  form.append('video', file, file.name);
  form.append('suggestedName', fileName);
  form.append('options', JSON.stringify(options));

  const pollController = new AbortController();
  const stopPolling = () => pollController.abort();
  client.signal.addEventListener('abort', stopPolling, { once: true });
  const polling = pollProgress(
    `${baseUrl}/video-gif-progress/${encodeURIComponent(jobId)}`,
    pollController.signal,
    fetchImpl,
    client.onProgress,
  );

  try {
    const response = await fetchImpl(`${baseUrl}/video-gif-export`, {
      method: 'POST',
      body: form,
      signal: client.signal,
      headers: { 'x-video-gif-job-id': jobId },
    });
    if (!response.ok) {
      let message = 'GIF 내보내기에 실패했습니다.';
      try { message = ((await response.json()) as { error?: string }).error || message; } catch (_) {}
      throw new Error(message);
    }
    const blob = await response.blob();
    const signature = new TextDecoder('ascii').decode(await blob.slice(0, 6).arrayBuffer());
    if (signature !== 'GIF87a' && signature !== 'GIF89a') {
      throw new Error('서버가 유효한 GIF를 반환하지 않았습니다.');
    }
    return {
      blob: blob.type === 'image/gif' ? blob : new Blob([blob], { type: 'image/gif' }),
      fileName,
      width: Number(response.headers.get('x-video-gif-width')) || 0,
      height: Number(response.headers.get('x-video-gif-height')) || 0,
      frameCount: Number(response.headers.get('x-video-gif-frames')) || 0,
      durationMs: Number(response.headers.get('x-video-gif-duration-ms')) || 0,
    };
  } finally {
    client.signal.removeEventListener('abort', stopPolling);
    stopPolling();
    await polling;
  }
}
