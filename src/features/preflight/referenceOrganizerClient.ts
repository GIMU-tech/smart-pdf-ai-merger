import { resolveAiReviewApiBaseUrl } from '../pdf/pdfProcessingClient';
import type {
  ReferenceCandidate,
  ReferenceCategory,
  ReferenceOrganizerResult,
} from './referenceOrganizer';
import type { InspectionRuleType, PreflightSeverity } from './preflightTypes';

export type ReferenceOrganizerProvider = 'configured' | 'codex_bridge' | 'openai';

type AiOrganizerItem = {
  id: string;
  category: ReferenceCategory;
  label: string;
  expected: string;
  ruleType: InspectionRuleType;
  severity: PreflightSeverity;
  confidence: number;
};

type CompletedEnvelope = {
  status: 'completed';
  provider?: string;
  model?: string;
  result: { schemaVersion: 1; items: AiOrganizerItem[] };
};

function isCompletedEnvelope(value: unknown): value is CompletedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const envelope = value as Partial<CompletedEnvelope>;
  return envelope.status === 'completed'
    && envelope.result?.schemaVersion === 1
    && Array.isArray(envelope.result.items);
}

async function errorCode(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
  return typeof data?.error?.code === 'string' ? data.error.code : `ai_review.http_${response.status}`;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(signal?.reason ?? new DOMException('취소됨', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function mergeAiReferenceOrganization(
  candidates: readonly ReferenceCandidate[],
  envelope: CompletedEnvelope,
): ReferenceOrganizerResult {
  const byId = new Map(envelope.result.items.map(item => [item.id, item]));
  return {
    schemaVersion: 1,
    candidates: candidates.map(candidate => {
      const item = byId.get(candidate.id);
      if (!item) return candidate;
      const enabled = item.category === 'required' || item.category === 'forbidden'
        ? true
        : candidate.enabled && item.category === candidate.category;
      return {
        ...candidate,
        enabled,
        category: item.category,
        label: item.label,
        expected: item.expected,
        ruleType: item.category === 'forbidden' ? 'forbiddenText' : item.ruleType,
        severity: item.severity,
        origin: 'ai',
        confidence: item.confidence,
      };
    }),
    warnings: [],
    provider: envelope.provider,
    model: envelope.model,
  };
}

export async function organizeReferenceCandidatesWithAi(
  candidates: readonly ReferenceCandidate[],
  provider: ReferenceOrganizerProvider,
  options: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    onProgress?: (message: string) => void;
    pollIntervalMs?: number;
    timeoutMs?: number;
  } = {},
): Promise<ReferenceOrganizerResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `${resolveAiReviewApiBaseUrl()}/ai-review/reference-organize`;
  options.onProgress?.('AI가 기준 자료의 의미를 분류하는 중');
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: options.signal,
    body: JSON.stringify({
      schemaVersion: 1,
      provider,
      candidates: candidates.map(candidate => ({
        id: candidate.id,
        label: candidate.label,
        expected: candidate.expected,
        sourceName: candidate.sourceName,
        sourceLocation: candidate.sourceLocation,
        sourceText: candidate.sourceText,
      })),
    }),
  });
  if (!response.ok) throw new Error(await errorCode(response));
  let value = await response.json() as unknown;
  if (isCompletedEnvelope(value)) return mergeAiReferenceOrganization(candidates, value);

  const jobId = value && typeof value === 'object' ? (value as { jobId?: unknown }).jobId : undefined;
  if (typeof jobId !== 'string') throw new Error('ai_review.invalid_response');
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 1500;
  while (Date.now() - startedAt < timeoutMs) {
    if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('취소됨', 'AbortError');
    options.onProgress?.('Codex Bridge가 기준 자료를 정리 중');
    await wait(pollIntervalMs, options.signal);
    const poll = await fetchImpl(`${endpoint}/${encodeURIComponent(jobId)}`, { signal: options.signal });
    if (!poll.ok) throw new Error(await errorCode(poll));
    value = await poll.json() as unknown;
    if (isCompletedEnvelope(value)) return mergeAiReferenceOrganization(candidates, value);
    if (value && typeof value === 'object' && (value as { status?: unknown }).status === 'failed') {
      const code = (value as { error?: { code?: unknown } }).error?.code;
      throw new Error(typeof code === 'string' ? code : 'ai_review.upstream_error');
    }
  }
  throw new Error('ai_review.timeout');
}