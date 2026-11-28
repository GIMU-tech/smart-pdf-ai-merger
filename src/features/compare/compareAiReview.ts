import { resolvePdfApiBaseUrl } from '../pdf/pdfProcessingClient';

export type CompareSeverity = 'critical' | 'high' | 'medium' | 'low';

export type CompareDiff = {
  id?: string;
  type: string;
  severity: string;
  desc?: string;
  before?: string;
  after?: string;
  bbox?: { x: number; y: number; width: number; height: number };
  textInfo?: { beforeStr?: string; afterStr?: string; diffs?: Array<[number, string]> };
  [key: string]: unknown;
};

export type CompareReviewItem = {
  id: string;
  category: string;
  severity: CompareSeverity | string;
  title: string;
  desc: string;
  relatedDiffs?: number[];
  relatedDiffIds?: string[];
  aiDecisionId?: string;
  aiSource?: 'deterministic' | 'ai';
  requiresHumanReview?: boolean;
  [key: string]: unknown;
};

export type ComparePageResult = {
  page: number;
  diffs: CompareDiff[];
  reviewItems?: CompareReviewItem[];
  pageSummary?: string;
  [key: string]: unknown;
};

export type CompareEvidence = {
  id: string;
  kind: 'native-text' | 'numeric-value' | 'image-region' | 'shape-region' | 'pixel-region' | 'layout-region';
  page: number;
  bbox?: { x: number; y: number; width: number; height: number };
  text?: string;
  normalizedText?: string;
  confidence: number;
  sourceDiffIds: string[];
};

export type CompareAiDecision = {
  id: string;
  action: 'keep' | 'merge' | 'suppress' | 'escalate';
  relatedDiffIds: string[];
  relatedReviewItemIds: string[];
  evidenceIds: string[];
  severity: CompareSeverity;
  category: 'number' | 'identifier' | 'warning' | 'copy' | 'image' | 'layout' | 'ocr-noise';
  title: string;
  description: string;
  confidence: number;
  requiresHumanReview: boolean;
};

export type CompareAiReviewState = {
  status: 'completed' | 'skipped' | 'failed';
  provider?: string;
  model?: string;
  decisions: CompareAiDecision[];
  warning?: string;
  suppressedCount: number;
};

export type CompareReportV2<Page extends ComparePageResult = ComparePageResult> = {
  schemaVersion: 2;
  deterministicResults: Page[];
  resolvedResults: Page[];
  evidence: CompareEvidence[];
  aiReview: CompareAiReviewState;
};

export type CompareAiReviewOptions = {
  enabled: boolean;
  policy?: 'false-positive-first' | 'balanced';
  baseUrl?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).sort().reduce<Record<string, unknown>>((result, key) => {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) result[key] = canonicalize(child);
      return result;
    }, {});
  }
  return value;
}

function stableHash(value: unknown): string {
  const text = JSON.stringify(canonicalize(value));
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

function stableId(prefix: 'diff' | 'review' | 'evidence' | 'bundle', value: unknown): string {
  return `${prefix}_${stableHash(value)}`;
}

function normalizeText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function fallbackReviewItems(page: ComparePageResult): CompareReviewItem[] {
  return page.diffs.map((diff, index) => ({
    id: `pending_${index}`,
    category: /number/i.test(diff.type) ? 'spec' : /text/i.test(diff.type) ? 'text' : 'layout',
    severity: diff.severity,
    title: diff.desc || diff.type,
    desc: diff.desc || diff.type,
    before: diff.before,
    after: diff.after,
    bbox: diff.bbox,
    relatedDiffs: [index],
    primaryDiffIndex: index,
  }));
}

function evidenceKind(diff: CompareDiff): CompareEvidence['kind'] {
  if (/number/i.test(diff.type)) return 'numeric-value';
  if (/text|ocr/i.test(diff.type)) return 'native-text';
  if (/shape/i.test(diff.type)) return 'shape-region';
  if (/layout|spacing|moved/i.test(diff.type)) return 'layout-region';
  return 'pixel-region';
}

function diffEvidenceText(diff: CompareDiff): string {
  return [
    diff.desc,
    diff.before,
    diff.after,
    diff.textInfo?.beforeStr,
    diff.textInfo?.afterStr,
  ].filter(value => typeof value === 'string' && value.trim()).join(' | ');
}

export function stabilizeCompareResults<Page extends ComparePageResult>(results: readonly Page[]): {
  results: Page[];
  evidence: CompareEvidence[];
} {
  const evidence: CompareEvidence[] = [];
  const pages = results.map(page => {
    const occurrences = new Map<string, number>();
    const diffs = page.diffs.map(diff => {
      const identity = { page: page.page, ...diff, id: undefined };
      const key = JSON.stringify(canonicalize(identity));
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      return { ...diff, id: stableId('diff', { identity, occurrence }) };
    });
    const sourceItems = page.reviewItems?.length ? page.reviewItems : fallbackReviewItems({ ...page, diffs });
    const reviewOccurrences = new Map<string, number>();
    const reviewItems = sourceItems.map(item => {
      const relatedDiffs = (item.relatedDiffs ?? []).filter(index => Number.isInteger(index) && diffs[index]);
      const relatedDiffIds = relatedDiffs.map(index => diffs[index].id!);
      const identity = {
        page: page.page,
        category: item.category,
        severity: item.severity,
        title: item.title,
        desc: item.desc,
        before: item.before,
        after: item.after,
        bbox: item.bbox,
        relatedDiffIds,
      };
      const key = JSON.stringify(canonicalize(identity));
      const occurrence = reviewOccurrences.get(key) ?? 0;
      reviewOccurrences.set(key, occurrence + 1);
      return {
        ...item,
        id: stableId('review', { identity, occurrence }),
        relatedDiffs,
        relatedDiffIds,
        aiSource: 'deterministic' as const,
      };
    });
    for (const diff of diffs) {
      const text = diffEvidenceText(diff);
      const base = {
        kind: evidenceKind(diff),
        page: page.page,
        bbox: diff.bbox,
        text,
        normalizedText: normalizeText(text),
        confidence: /ocr/i.test(diff.type) ? 0.6 : 1,
        sourceDiffIds: [diff.id!],
      };
      evidence.push({ id: stableId('evidence', base), ...base });
    }
    return { ...page, diffs, reviewItems } as Page;
  });
  return { results: pages, evidence };
}

function protectedText(value: unknown): boolean {
  const text = normalizeText(value);
  return /\d/.test(text) || /(?:sku|model|모델|품번|식별|경고|주의|금지)/i.test(text);
}

function isProtectedDecision(
  decision: CompareAiDecision,
  diffs: Map<string, CompareDiff>,
  items: Map<string, CompareReviewItem>,
): boolean {
  if (['number', 'identifier', 'warning'].includes(decision.category) || decision.severity === 'critical') return true;
  for (const id of decision.relatedDiffIds) {
    const diff = diffs.get(id);
    if (diff && (diff.severity === 'critical' || /number|warning/i.test(diff.type)
      || protectedText([diff.desc, diff.before, diff.after].join(' ')))) return true;
  }
  for (const id of decision.relatedReviewItemIds) {
    const item = items.get(id);
    if (item && (item.severity === 'critical' || ['identity', 'spec', 'warning'].includes(item.category)
      || protectedText([item.title, item.desc, item.before, item.after].join(' ')))) return true;
  }
  return false;
}

function policyDecision(
  decision: CompareAiDecision,
  diffs: Map<string, CompareDiff>,
  items: Map<string, CompareReviewItem>,
): CompareAiDecision {
  if (decision.confidence < 0.75) {
    return { ...decision, action: 'keep', requiresHumanReview: true };
  }
  if (decision.action === 'suppress') {
    const suppressibleCategory = ['image', 'layout', 'ocr-noise'].includes(decision.category);
    if (!suppressibleCategory || decision.severity !== 'low' || isProtectedDecision(decision, diffs, items)) {
      return { ...decision, action: 'keep', requiresHumanReview: true };
    }
  }
  return decision;
}

function applyDecisions<Page extends ComparePageResult>(
  pages: readonly Page[],
  rawDecisions: readonly CompareAiDecision[],
): { results: Page[]; decisions: CompareAiDecision[]; suppressedCount: number } {
  const diffs = new Map<string, CompareDiff>();
  const items = new Map<string, CompareReviewItem>();
  for (const page of pages) {
    page.diffs.forEach(diff => diff.id && diffs.set(diff.id, diff));
    page.reviewItems?.forEach(item => items.set(item.id, item));
  }
  const decisions = rawDecisions.map(decision => policyDecision(decision, diffs, items));
  const suppressedIds = new Set(decisions.filter(decision => decision.action === 'suppress')
    .flatMap(decision => decision.relatedReviewItemIds));
  const decisionByReviewId = new Map(decisions.flatMap(decision => (
    decision.relatedReviewItemIds.map(id => [id, decision] as const)
  )));
  const resolved = pages.map(page => ({
    ...page,
    reviewItems: (page.reviewItems ?? []).filter(item => !suppressedIds.has(item.id)).map(item => {
      const decision = decisionByReviewId.get(item.id);
      if (!decision) return item;
      return {
        ...item,
        severity: decision.action === 'escalate' ? decision.severity : item.severity,
        desc: decision.description,
        aiDecisionId: decision.id,
        aiSource: 'ai' as const,
        requiresHumanReview: decision.requiresHumanReview,
      };
    }),
  })) as Page[];
  return { results: resolved, decisions, suppressedCount: suppressedIds.size };
}

function createRequest(results: readonly ComparePageResult[], evidence: readonly CompareEvidence[], policy: string) {
  const references = {
    diffIds: results.flatMap(page => page.diffs.map(diff => diff.id!)).sort(),
    reviewItemIds: results.flatMap(page => (page.reviewItems ?? []).map(item => item.id)).sort(),
    ruleIds: [],
  };
  const bundleBase = { schemaVersion: 1, reviewType: 'comparison' as const, evidence, references };
  return {
    schemaVersion: 1,
    promptVersion: 1,
    policy,
    bundle: { ...bundleBase, bundleId: stableId('bundle', bundleBase) },
  };
}

async function warningFrom(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
  return typeof body?.error?.code === 'string' ? body.error.code : `ai_review.http_${response.status}`;
}

export async function reviewComparisonResults<Page extends ComparePageResult>(
  rawResults: readonly Page[],
  options: CompareAiReviewOptions,
): Promise<CompareReportV2<Page>> {
  const stabilized = stabilizeCompareResults(rawResults);
  const skipped: CompareAiReviewState = {
    status: 'skipped', decisions: [], suppressedCount: 0,
  };
  if (!options.enabled) {
    return {
      schemaVersion: 2,
      deterministicResults: stabilized.results,
      resolvedResults: stabilized.results,
      evidence: stabilized.evidence,
      aiReview: skipped,
    };
  }
  try {
    const fetchImpl = options.fetch ?? fetch;
    const response = await fetchImpl(`${options.baseUrl ?? resolvePdfApiBaseUrl()}/ai-review/comparison`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(createRequest(stabilized.results, stabilized.evidence, options.policy ?? 'false-positive-first')),
      signal: options.signal,
    });
    if (!response.ok) throw new Error(await warningFrom(response));
    const envelope = await response.json() as {
      status?: unknown;
      provider?: unknown;
      model?: unknown;
      review?: { schemaVersion?: unknown; decisions?: unknown };
    };
    if (envelope.status !== 'completed' || envelope.review?.schemaVersion !== 1
      || !Array.isArray(envelope.review.decisions)) throw new Error('ai_review.invalid_response');
    const applied = applyDecisions(stabilized.results, envelope.review.decisions as CompareAiDecision[]);
    return {
      schemaVersion: 2,
      deterministicResults: stabilized.results,
      resolvedResults: applied.results,
      evidence: stabilized.evidence,
      aiReview: {
        status: 'completed',
        provider: typeof envelope.provider === 'string' ? envelope.provider : undefined,
        model: typeof envelope.model === 'string' ? envelope.model : undefined,
        decisions: applied.decisions,
        suppressedCount: applied.suppressedCount,
      },
    };
  } catch (error) {
    if (options.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    return {
      schemaVersion: 2,
      deterministicResults: stabilized.results,
      resolvedResults: stabilized.results,
      evidence: stabilized.evidence,
      aiReview: {
        status: 'failed',
        decisions: [],
        suppressedCount: 0,
        warning: error instanceof Error ? error.message : 'ai_review.upstream_error',
      },
    };
  }
}
