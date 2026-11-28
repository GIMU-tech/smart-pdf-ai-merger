import { resolveAiReviewApiBaseUrl } from '../pdf/pdfProcessingClient';
import { extractPdfTextWithLocalOcr } from '../preflight/localOcrClient';
import {
  buildComparisonPairReviewPackage,
  planPrintComparisonOcrPages,
  type ComparisonModelRoutingCandidate,
  type ComparisonPairReviewPackage,
  type LocalComparePage,
} from './comparisonReviewPackage';

export type ComparisonAiFindingCategory =
  | 'identifier' | 'number' | 'copy' | 'warning' | 'barcode'
  | 'image' | 'dieline' | 'geometry' | 'layout' | 'other';
export type ComparisonAiSeverity = 'critical' | 'high' | 'medium' | 'low';
export type ComparisonAiSuggestedDisposition = 'fix_required' | 'review' | 'likely_nuisance';
export type ComparisonHumanDisposition = 'fix_required' | 'intended' | 'review' | 'ignore';

export type NormalizedComparisonBbox = { x: number; y: number; width: number; height: number };

export type ComparisonAiFinding = {
  id: string;
  category: ComparisonAiFindingCategory;
  severity: ComparisonAiSeverity;
  pageBefore: number | null;
  pageAfter: number | null;
  beforeText: string;
  afterText: string;
  bboxBefore: NormalizedComparisonBbox | null;
  bboxAfter: NormalizedComparisonBbox | null;
  description: string;
  suggestedDisposition: ComparisonAiSuggestedDisposition;
  confidence: number;
  evidenceIds: string[];
};

export type ComparisonAiUsage = {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  estimated?: boolean;
};

export type ComparisonDocumentReviewResult = {
  status: 'completed';
  provider: string;
  model?: string;
  reasoningEffort?: string;
  findings: ComparisonAiFinding[];
  alignmentSuppressedCount: number;
  usage: ComparisonAiUsage | null;
  packageSummary: ComparisonPairReviewPackage['manifest'];
  routing: {
    initialModel: string;
    finalModel: string;
    reasoningEffort: string;
    escalated: boolean;
    reasons: string[];
    modelsUsed: string[];
    unresolvedBeforeEscalation: number;
    remainingUnresolved: number;
  };
};

type Dependencies = {
  fetch?: typeof fetch;
  baseUrl?: string;
  extractText?: typeof extractPdfTextWithLocalOcr;
  buildPackage?: typeof buildComparisonPairReviewPackage;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
};

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
}

function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(done, milliseconds);
    function done() {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }
    function cancel() {
      window.clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError'));
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

async function safeJson(response: Response): Promise<any> {
  return response.json().catch(() => null);
}

function errorMessage(payload: any, fallback: string): string {
  const message = payload?.error?.message || payload?.error || payload?.message;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

function isWholePageTranslationFinding(
  finding: ComparisonAiFinding,
  packageSummary: ComparisonPairReviewPackage['manifest'],
): boolean {
  if (finding.category !== 'layout' || finding.suggestedDisposition !== 'likely_nuisance') return false;
  const page = finding.pageAfter ?? finding.pageBefore;
  if (!page) return false;
  const alignment = packageSummary.pageAlignments.find(item => item.page === page);
  if (!alignment?.applied) return false;
  const box = finding.bboxAfter ?? finding.bboxBefore;
  const area = box ? box.width * box.height : 0;
  const translationWords = /(전체|대지|페이지|아트워크|도면).*(이동|정렬)|translation|translated|whole[- ]?(page|artwork)/i.test(finding.description);
  return area >= 0.35 || (!box && translationWords);
}

export function suppressWholePageTranslationFindings(
  findings: readonly ComparisonAiFinding[],
  packageSummary: ComparisonPairReviewPackage['manifest'],
) {
  const visible = findings.filter(finding => !isWholePageTranslationFinding(finding, packageSummary));
  return { findings: visible, suppressedCount: findings.length - visible.length };
}

function completedResult(payload: any, packageSummary: ComparisonPairReviewPackage['manifest']): ComparisonDocumentReviewResult {
  if (payload?.status !== 'completed' || payload?.review?.schemaVersion !== 1 || !Array.isArray(payload.review.findings)) {
    throw new Error('AI 전체 비교 응답 형식이 올바르지 않습니다.');
  }
  const filtered = suppressWholePageTranslationFindings(payload.review.findings as ComparisonAiFinding[], packageSummary);
  return {
    status: 'completed',
    provider: typeof payload.provider === 'string' ? payload.provider : 'unknown',
    model: typeof payload.model === 'string' ? payload.model : undefined,
    reasoningEffort: typeof payload.reasoningEffort === 'string' ? payload.reasoningEffort : undefined,
    findings: filtered.findings,
    alignmentSuppressedCount: filtered.suppressedCount,
    usage: payload.usage && typeof payload.usage === 'object' ? payload.usage as ComparisonAiUsage : null,
    packageSummary,
    routing: {
      initialModel: typeof payload.model === 'string' ? payload.model : 'unknown',
      finalModel: typeof payload.model === 'string' ? payload.model : 'unknown',
      reasoningEffort: typeof payload.reasoningEffort === 'string' ? payload.reasoningEffort : 'high',
      escalated: false,
      reasons: [],
      modelsUsed: typeof payload.model === 'string' ? [payload.model] : [],
      unresolvedBeforeEscalation: 0,
      remainingUnresolved: 0,
    },
  };
}

function overlapRatio(
  left: NormalizedComparisonBbox,
  right: NormalizedComparisonBbox,
): number {
  const x0 = Math.max(left.x, right.x);
  const y0 = Math.max(left.y, right.y);
  const x1 = Math.min(left.x + left.width, right.x + right.width);
  const y1 = Math.min(left.y + left.height, right.y + right.height);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const smaller = Math.min(left.width * left.height, right.width * right.height);
  return smaller > 0 ? intersection / smaller : 0;
}

function compactCandidateText(value: string): string {
  return value.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
}

function candidateCoveredByFinding(candidate: ComparisonModelRoutingCandidate, finding: ComparisonAiFinding): boolean {
  const page = finding.pageAfter ?? finding.pageBefore;
  if (page !== candidate.page) return false;
  for (const box of [finding.bboxBefore, finding.bboxAfter]) {
    if (!box) continue;
    const findingArea = box.width * box.height;
    if (finding.suggestedDisposition === 'likely_nuisance' && findingArea >= 0.35) continue;
    if (overlapRatio(candidate.bbox, box) >= 0.14) return true;
  }
  if (candidate.kind !== 'text-mismatch') return false;
  const arrow = candidate.label.indexOf('→');
  if (arrow < 0) return false;
  const before = compactCandidateText(candidate.label.slice(candidate.label.indexOf(':') + 1, arrow));
  const after = compactCandidateText(candidate.label.slice(arrow + 1));
  const findingText = compactCandidateText(`${finding.beforeText} ${finding.afterText} ${finding.description}`);
  return (before.length >= 4 && findingText.includes(before)) || (after.length >= 4 && findingText.includes(after));
}

export function unresolvedComparisonRoutingCandidates(
  candidates: readonly ComparisonModelRoutingCandidate[],
  findings: readonly ComparisonAiFinding[],
): ComparisonModelRoutingCandidate[] {
  return candidates.filter(candidate => !findings.some(finding => candidateCoveredByFinding(candidate, finding)));
}

function mergeUsage(left: ComparisonAiUsage | null, right: ComparisonAiUsage | null): ComparisonAiUsage | null {
  if (!left) return right;
  if (!right) return left;
  const numericKeys: Array<keyof ComparisonAiUsage> = [
    'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'totalTokens',
  ];
  const merged: ComparisonAiUsage = { estimated: Boolean(left.estimated || right.estimated) };
  for (const key of numericKeys) {
    const a = left[key];
    const b = right[key];
    if (typeof a === 'number' || typeof b === 'number') {
      (merged as Record<string, unknown>)[key] = Number(a || 0) + Number(b || 0);
    }
  }
  return merged;
}

export async function runWholeDocumentComparison(
  input: {
    beforeFile: File;
    afterFile: File;
    localResults?: readonly LocalComparePage[];
    provider?: 'configured' | 'codex_bridge' | 'openai';
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  },
  dependencies: Dependencies = {},
): Promise<ComparisonDocumentReviewResult> {
  const fetchImpl = dependencies.fetch ?? fetch;
  const extractText = dependencies.extractText ?? extractPdfTextWithLocalOcr;
  const buildPackage = dependencies.buildPackage ?? buildComparisonPairReviewPackage;
  const sleep = dependencies.sleep ?? defaultSleep;
  const baseUrl = dependencies.baseUrl ?? resolveAiReviewApiBaseUrl();
  const useOptimizedOcrRouting = !dependencies.extractText && !dependencies.buildPackage;
  abortIfNeeded(input.signal);

  let beforeExtracted;
  let afterExtracted;
  let skipVisualDetailPages: number[] = [];
  if (useOptimizedOcrRouting) {
    input.onProgress?.('Before / After 텍스트 레이어와 빠른 시각 변화 확인 중');
    const [beforeNative, afterNative] = await Promise.all([
      extractText(input.beforeFile, { signal: input.signal, mode: 'print-comparison', pages: [] }),
      extractText(input.afterFile, { signal: input.signal, mode: 'print-comparison', pages: [] }),
    ]);
    const ocrPlan = await planPrintComparisonOcrPages(
      input.beforeFile,
      input.afterFile,
      beforeNative,
      afterNative,
      { signal: input.signal, onProgress: input.onProgress },
    );
    skipVisualDetailPages = [...ocrPlan.skipVisualDetailPages];
    if (ocrPlan.pages.length) {
      input.onProgress?.(`변경 가능성이 있는 ${ocrPlan.pages.length}페이지만 고정밀 OCR 처리 중`);
      [beforeExtracted, afterExtracted] = await Promise.all([
        extractText(input.beforeFile, { signal: input.signal, mode: 'print-comparison', pages: ocrPlan.pages }),
        extractText(input.afterFile, { signal: input.signal, mode: 'print-comparison', pages: ocrPlan.pages }),
      ]);
    } else {
      beforeExtracted = beforeNative;
      afterExtracted = afterNative;
    }
  } else {
    input.onProgress?.('Before / After 텍스트와 OCR 증거 추출 중');
    [beforeExtracted, afterExtracted] = await Promise.all([
      extractText(input.beforeFile, { signal: input.signal, mode: 'print-comparison' }),
      extractText(input.afterFile, { signal: input.signal, mode: 'print-comparison' }),
    ]);
  }
  abortIfNeeded(input.signal);

  const reviewPackage = await buildPackage(
    input.beforeFile,
    input.afterFile,
    beforeExtracted,
    afterExtracted,
    input.localResults ?? [],
    {
      signal: input.signal,
      onProgress: input.onProgress,
      skipVisualDetailPages,
    },
  );
  abortIfNeeded(input.signal);

  const routingPlan = reviewPackage.manifest.modelRouting ?? {
    initialModel: 'gpt-5.6-sol' as const,
    reasoningEffort: 'high' as const,
    reasons: ['routing-metadata-unavailable'],
    mustExplainRegions: [],
  };
  const modelLabel = (model: string) => model.includes('luna') ? 'LUNA' : model.includes('sol') ? 'SOL' : model;

  const requestReview = async (model: 'gpt-5.6-luna' | 'gpt-5.6-sol') => {
    input.onProgress?.(`${modelLabel(model)} high 전체 비교 요청 중 · ${Math.round(reviewPackage.manifest.combinedBytes / 1024 / 1024 * 10) / 10} MiB`);
    const form = new FormData();
    form.append('provider', input.provider ?? 'codex_bridge');
    form.append('model', model);
    form.append('reasoningEffort', routingPlan.reasoningEffort);
    form.append('request', JSON.stringify(reviewPackage.request));
    form.append('manifest', JSON.stringify(reviewPackage.manifest));
    form.append('evidence', reviewPackage.evidence, 'comparison-evidence.json');
    reviewPackage.beforePageImages.forEach(image => form.append('beforePageImages', image.blob, image.name));
    reviewPackage.afterPageImages.forEach(image => form.append('afterPageImages', image.blob, image.name));
    (reviewPackage.detailImages || []).forEach(image => form.append('detailImages', image.blob, image.name));

    const response = await fetchImpl(`${baseUrl}/ai-review/comparison-package`, {
      method: 'POST',
      body: form,
      signal: input.signal,
    });
    const payload = await safeJson(response);
    if (!response.ok) throw new Error(errorMessage(payload, `AI 전체 비교 요청에 실패했습니다 (${response.status}).`));
    if (payload?.status === 'completed') return completedResult(payload, reviewPackage.manifest);
    if (payload?.status !== 'queued' || typeof payload.jobId !== 'string') {
      throw new Error('AI 전체 비교 작업 ID를 받지 못했습니다.');
    }

    const startedAt = Date.now();
    const timeoutMs = 30 * 60 * 1000;
    let pollCount = 0;
    while (Date.now() - startedAt < timeoutMs) {
      abortIfNeeded(input.signal);
      pollCount += 1;
      input.onProgress?.(`${modelLabel(model)} high 전체 비교 중 · ${pollCount}회 확인`);
      await sleep(1200, input.signal);
      const poll = await fetchImpl(`${baseUrl}/ai-review/comparison-package/${encodeURIComponent(payload.jobId)}`, {
        method: 'GET',
        signal: input.signal,
        headers: { Accept: 'application/json' },
      });
      const pollPayload = await safeJson(poll);
      if (!poll.ok) throw new Error(errorMessage(pollPayload, `AI 전체 비교 상태 확인에 실패했습니다 (${poll.status}).`));
      if (pollPayload?.status === 'completed') return completedResult(pollPayload, reviewPackage.manifest);
      if (pollPayload?.status === 'failed') throw new Error(errorMessage(pollPayload, 'GPT 전체 비교가 실패했습니다.'));
    }
    throw new Error('GPT 전체 비교 제한 시간을 초과했습니다.');
  };

  input.onProgress?.(
    routingPlan.initialModel === 'gpt-5.6-luna'
      ? '자동 모델 선택 · 텍스트 레이어가 안정적이어서 LUNA high로 1차 검수'
      : `자동 모델 선택 · 정밀 신호 ${routingPlan.reasons.length}개로 SOL high 사용`,
  );
  const first = await requestReview(routingPlan.initialModel);
  const unresolved = routingPlan.initialModel === 'gpt-5.6-luna'
    ? unresolvedComparisonRoutingCandidates(routingPlan.mustExplainRegions, first.findings)
    : [];
  if (routingPlan.initialModel !== 'gpt-5.6-luna' || unresolved.length === 0) {
    return {
      ...first,
      routing: {
        initialModel: routingPlan.initialModel,
        finalModel: first.model || routingPlan.initialModel,
        reasoningEffort: first.reasoningEffort || routingPlan.reasoningEffort,
        escalated: false,
        reasons: routingPlan.reasons,
        modelsUsed: [first.model || routingPlan.initialModel],
        unresolvedBeforeEscalation: 0,
        remainingUnresolved: 0,
      },
    };
  }

  input.onProgress?.(`LUNA가 로컬 변화 후보 ${unresolved.length}개를 설명하지 못해 SOL high로 자동 재검수 중`);
  const second = await requestReview('gpt-5.6-sol');
  const remaining = unresolvedComparisonRoutingCandidates(routingPlan.mustExplainRegions, second.findings);
  return {
    ...second,
    usage: mergeUsage(first.usage, second.usage),
    routing: {
      initialModel: routingPlan.initialModel,
      finalModel: second.model || 'gpt-5.6-sol',
      reasoningEffort: second.reasoningEffort || routingPlan.reasoningEffort,
      escalated: true,
      reasons: [...routingPlan.reasons, 'luna-unresolved-local-candidates'],
      modelsUsed: [first.model || routingPlan.initialModel, second.model || 'gpt-5.6-sol'],
      unresolvedBeforeEscalation: unresolved.length,
      remainingUnresolved: remaining.length,
    },
  };
}
