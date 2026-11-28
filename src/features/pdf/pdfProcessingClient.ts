export type PdfApiLocation = Pick<Location, 'hostname' | 'origin' | 'protocol'>;

export type PdfProcessingClientDependencies = {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

export type OutlinePdfResponse = {
  blob: Blob;
  fileName: string;
  originalName: string;
};

export type CompareProgress = {
  phase: 'uploading' | 'polling' | 'completed';
  pollCount: number;
  elapsedMs: number;
  message: string;
};

export type ComparePdfResponse<Result = unknown> = {
  taskId?: string;
  results: Result[];
};

export type ComparePdfInput = {
  fileA: File;
  fileB: File;
  sensitivity?: number;
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal: AbortSignal;
  onProgress?: (progress: CompareProgress) => void;
};

type JsonRecord = Record<string, unknown>;

const DEFAULT_COMPARE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_COMPARE_POLL_INTERVAL_MS = 1500;

function normalizeHostname(hostname: string): string {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function isTailscaleIpv4(hostname: string): boolean {
  const parts = normalizeHostname(hostname).split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map(part => Number(part));
  if (octets.some((octet, index) => !Number.isInteger(octet) || octet < 0 || octet > 255 || String(octet) !== parts[index])) {
    return false;
  }
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

function isTailscaleIpv6(hostname: string): boolean {
  return normalizeHostname(hostname).startsWith('fd7a:115c:a1e0:');
}

export function isTrustedLocalBackendHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  return isLoopbackHostname(normalized)
    || isTailscaleIpv4(normalized)
    || isTailscaleIpv6(normalized)
    || normalized.endsWith('.ts.net');
}

export function isTrustedLocalBackendUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return isTrustedLocalBackendHostname(url.hostname);
  } catch {
    return false;
  }
}

export function resolvePdfApiBaseUrl(locationValue?: PdfApiLocation): string {
  const currentLocation = locationValue
    ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!currentLocation) return 'http://localhost:8080';
  if (currentLocation.protocol === 'file:') return 'http://localhost:8080';
  if (isLoopbackHostname(currentLocation.hostname)) {
    // Vite 개발 서버(3000)는 별도 API 서버(8080)를 사용한다. Express가
    // 프론트까지 제공하는 3001 등의 로컬 실행은 동일 출처 API를 사용해야
    // 오래된 8080 프로세스로 요청이 잘못 전달되지 않는다.
    return /:3000$/.test(currentLocation.origin)
      ? 'http://localhost:8080'
      : currentLocation.origin;
  }
  if (currentLocation.hostname.includes('vercel.app')) {
    return 'https://smart-pdf-ai-merger.onrender.com';
  }
  return currentLocation.origin;
}

function formatUrlHostname(hostname: string): string {
  const normalized = normalizeHostname(hostname);
  return normalized.includes(':') ? `[${normalized}]` : normalized;
}

export function resolveLocalBackendUploadBaseUrl(locationValue?: PdfApiLocation): string {
  const currentLocation = locationValue
    ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!currentLocation) return 'http://localhost:8080';

  // File-heavy local requests (OCR, AI review packages, etc.) are more reliable
  // when Tailscale clients talk directly to the local API instead of traversing
  // Tailscale Serve + Vite's development proxy. Only trusted Tailscale hosts over
  // HTTP use this direct path; all other cases keep the existing API resolution.
  if (currentLocation.protocol === 'http:'
    && !isLoopbackHostname(currentLocation.hostname)
    && isTrustedLocalBackendHostname(currentLocation.hostname)) {
    return `http://${formatUrlHostname(currentLocation.hostname)}:8080`;
  }

  return resolvePdfApiBaseUrl(currentLocation);
}

export function resolveAiReviewApiBaseUrl(locationValue?: PdfApiLocation): string {
  return resolveLocalBackendUploadBaseUrl(locationValue);
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

function defaultSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(finish, milliseconds);
    function finish() {
      signal.removeEventListener('abort', cancel);
      resolve();
    }
    function cancel() {
      clearTimeout(timeoutId);
      signal.removeEventListener('abort', cancel);
      reject(abortError(signal));
    }
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}

async function responseJson(response: Response, fallback: string): Promise<JsonRecord> {
  const data = await response.json().catch(() => ({ error: fallback }));
  return data && typeof data === 'object' ? data as JsonRecord : { error: fallback };
}

function errorMessage(data: JsonRecord, fallback: string): string {
  return typeof data.error === 'string' && data.error ? data.error : fallback;
}

export function decodeBase64Pdf(fileData: string): Blob {
  const binary = atob(fileData);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: 'application/pdf' });
}

export async function processOutlinePdf(
  file: File,
  signal: AbortSignal,
  dependencies: PdfProcessingClientDependencies = {},
): Promise<OutlinePdfResponse> {
  throwIfAborted(signal);
  const formData = new FormData();
  formData.append('file', file);
  const fetchImpl = dependencies.fetch ?? fetch;
  const response = await fetchImpl(`${dependencies.baseUrl ?? resolvePdfApiBaseUrl()}/process-outline`, {
    method: 'POST',
    body: formData,
    signal,
  });
  const data = await responseJson(response, '서버 연결에 실패했습니다.');
  if (!response.ok) throw new Error(errorMessage(data, '아웃라인 서버 처리 오류'));
  if (data.success !== true || typeof data.fileData !== 'string') {
    throw new Error(errorMessage(data, '변환 결과 파일을 받지 못했습니다.'));
  }
  throwIfAborted(signal);
  return {
    blob: decodeBase64Pdf(data.fileData),
    fileName: typeof data.fileName === 'string'
      ? data.fileName
      : `(인쇄용)${file.name.replace(/\.[^.]+$/, '')}.pdf`,
    originalName: typeof data.originalName === 'string' ? data.originalName : file.name.replace(/\.[^.]+$/, ''),
  };
}

export async function comparePdfs<Result = unknown>(
  input: ComparePdfInput,
  dependencies: PdfProcessingClientDependencies = {},
): Promise<ComparePdfResponse<Result>> {
  const fetchImpl = dependencies.fetch ?? fetch;
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? defaultSleep;
  const baseUrl = dependencies.baseUrl ?? resolvePdfApiBaseUrl();
  const timeoutMs = input.timeoutMs ?? DEFAULT_COMPARE_TIMEOUT_MS;
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_COMPARE_POLL_INTERVAL_MS;
  const startedAt = now();
  let pollCount = 0;

  throwIfAborted(input.signal);
  input.onProgress?.({ phase: 'uploading', pollCount, elapsedMs: 0, message: 'PDF 업로드 중' });
  const formData = new FormData();
  formData.append('fileA', input.fileA);
  formData.append('fileB', input.fileB);
  formData.append('sensitivity', String(input.sensitivity ?? 50));
  const startResponse = await fetchImpl(`${baseUrl}/compare-pdfs`, {
    method: 'POST',
    body: formData,
    signal: input.signal,
  });
  const startData = await responseJson(startResponse, '서버 비교 처리 중 에러가 발생했습니다.');
  throwIfAborted(input.signal);
  if (now() - startedAt >= timeoutMs) {
    throw new Error('비교 시간이 너무 오래 걸려 중단했습니다. 정밀도를 낮춰 다시 시도해 주세요.');
  }
  if (!startResponse.ok) throw new Error(errorMessage(startData, '서버 응답 오류'));
  if (startData.success !== true) throw new Error(errorMessage(startData, '비교 중 오류가 발생했습니다.'));
  if (Array.isArray(startData.results)) {
    input.onProgress?.({ phase: 'completed', pollCount, elapsedMs: now() - startedAt, message: 'PDF 비교 완료' });
    return { results: startData.results as Result[] };
  }
  if (typeof startData.taskId !== 'string' || !startData.taskId) {
    throw new Error('비교 작업 ID를 받지 못했습니다.');
  }

  const taskId = startData.taskId;
  while (true) {
    throwIfAborted(input.signal);
    const elapsedBeforeWait = now() - startedAt;
    if (elapsedBeforeWait >= timeoutMs) {
      throw new Error('비교 시간이 너무 오래 걸려 중단했습니다. 정밀도를 낮춰 다시 시도해 주세요.');
    }
    input.onProgress?.({
      phase: 'polling',
      pollCount,
      elapsedMs: elapsedBeforeWait,
      message: 'PDF 구조/텍스트/이미지 차이 분석 중',
    });
    await sleep(Math.min(pollIntervalMs, timeoutMs - elapsedBeforeWait), input.signal);
    throwIfAborted(input.signal);
    if (now() - startedAt >= timeoutMs) {
      throw new Error('비교 시간이 너무 오래 걸려 중단했습니다. 정밀도를 낮춰 다시 시도해 주세요.');
    }
    pollCount++;
    const statusResponse = await fetchImpl(`${baseUrl}/compare-status/${encodeURIComponent(taskId)}`, {
      signal: input.signal,
    });
    const statusData = await responseJson(statusResponse, '작업 상태 확인에 실패했습니다.');
    throwIfAborted(input.signal);
    if (now() - startedAt >= timeoutMs) {
      throw new Error('비교 시간이 너무 오래 걸려 중단했습니다. 정밀도를 낮춰 다시 시도해 주세요.');
    }
    if (!statusResponse.ok) throw new Error(errorMessage(statusData, '작업 상태 확인 오류'));
    if (statusData.success !== true) throw new Error(errorMessage(statusData, '서버 작업 조회 실패'));
    if (statusData.status === 'failed') {
      throw new Error(errorMessage(statusData, '비교 중 오류가 발생했습니다.'));
    }
    if (statusData.status === 'completed') {
      const result = statusData.result;
      const results = result && typeof result === 'object'
        ? (result as JsonRecord).results
        : undefined;
      if (!Array.isArray(results)) throw new Error('비교 결과 보고서 형식이 올바르지 않습니다.');
      input.onProgress?.({
        phase: 'completed',
        pollCount,
        elapsedMs: now() - startedAt,
        message: 'PDF 비교 완료',
      });
      return { taskId, results: results as Result[] };
    }
  }
}
