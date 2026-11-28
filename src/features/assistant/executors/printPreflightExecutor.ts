import type { CapabilityExecutor, WorkflowArtifact } from '../core/capabilityTypes';
import { resolveAiReviewApiBaseUrl, resolvePdfApiBaseUrl } from '../../pdf/pdfProcessingClient';
import { runBasicLanguageChecks } from '../../preflight/basicLanguageChecks';
import { createDefaultInspectionProfile, withDefaultInspectionRules } from '../../preflight/defaultInspectionProfile';
import { runDeterministicPreflight } from '../../preflight/deterministicRules';
import { parseInspectionProfileJson } from '../../preflight/inspectionProfile';
import {
  stablePreflightId,
  type PdfJsModule,
} from '../../preflight/pdfTextExtraction';
import { extractPdfTextWithLocalOcr } from '../../preflight/localOcrClient';
import { renderPdfPageImages } from '../../preflight/pdfPageImages';
import { buildPreflightReviewPackage } from '../../preflight/reviewPackage/buildReviewPackage';
import type { PreflightReviewPackage } from '../../preflight/reviewPackage/reviewPackageTypes';
import {
  applyAiPreflightResult,
  createDeterministicReport,
  markAiPreflightFailed,
} from '../../preflight/resultPolicy';
import type { ExtractedPdfText, PreflightFinding, PreflightPageImage, PreflightReport, ReviewEvidence } from '../../preflight/preflightTypes';
import { safeOutputBaseName } from './pdfSplitExecutor';

export type PrintPreflightExecutorDependencies = {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  createId?: () => string;
  pdfjs?: PdfJsModule;
  extractText?: typeof extractPdfTextWithLocalOcr;
  renderPageImages?: typeof renderPdfPageImages;
  buildReviewPackage?: typeof buildPreflightReviewPackage;
};

function deduplicateLocalFindings(findings: PreflightFinding[]): PreflightFinding[] {
  const unique = new Map<string, PreflightFinding>();
  for (const finding of findings) {
    const key = `${finding.page}:${finding.foundText ?? ''}:${finding.expectedText ?? ''}:${finding.status}`;
    const previous = unique.get(key);
    if (!previous || finding.confidence > previous.confidence) unique.set(key, finding);
  }
  return [...unique.values()];
}

export function applyOcrConfidencePolicy(findings: PreflightFinding[], extracted: ExtractedPdfText): PreflightFinding[] {
  const evidence = new Map(extracted.pages.map(page => [page.evidence.id, page.evidence]));
  return findings.map(finding => {
    const ocrEvidence = finding.evidenceIds
      .map(id => evidence.get(id))
      .filter((item): item is ReviewEvidence => item?.kind === 'ocr-text');
    if (ocrEvidence.length === 0) return finding;

    const lowConfidence = ocrEvidence.some(item => item.confidence < 0.8);
    const quantityCandidates = finding.ruleLabel?.includes('QUANTITY')
      ? (finding.foundText?.split(',').map(value => value.trim()).filter(Boolean) ?? [])
      : [];
    const unresolvedOcrFailure = finding.status === 'fail'
      && (!finding.foundText?.trim() || quantityCandidates.length > 1);
    const uncertainPass = finding.status === 'pass'
      && ['critical', 'high'].includes(finding.severity)
      && lowConfidence;
    const uncertainFailure = finding.status === 'fail' && lowConfidence;
    if (!unresolvedOcrFailure && !uncertainPass && !uncertainFailure) return finding;

    const confidence = Math.min(...ocrEvidence.map(item => item.confidence));
    const reason = unresolvedOcrFailure ? 'ocr-unresolved' : 'ocr-confidence';
    return {
      ...finding,
      id: stablePreflightId('finding', { originalId: finding.id, status: 'review', reason }),
      status: 'review',
      description: unresolvedOcrFailure
        ? `${finding.ruleLabel ?? '검수 항목'}: OCR에서 기준값을 확실히 찾지 못했습니다. 실제 누락인지 작은 글씨 인식 누락인지 직접 확인이 필요합니다.`
        : `${finding.ruleLabel ?? '검수 항목'}: OCR로 읽은 값의 신뢰도가 낮아 직접 확인이 필요합니다.`,
      suggestedFix: `${finding.page}페이지에서 표시된 기준값과 원본 글자를 확대해 직접 대조해 주세요.`,
      confidence,
    };
  });
}

function sourceBlob(artifact: WorkflowArtifact): Blob {
  if (!artifact.blob) throw new Error(`PDF artifact에 Blob이 없습니다: ${artifact.id}`);
  return artifact.blob;
}

function extractionFallback(sourceName: string): { extracted: ExtractedPdfText; finding: PreflightFinding } {
  const evidence = {
    id: stablePreflightId('evidence', { sourceName, extraction: 'failed' }),
    kind: 'native-text' as const,
    page: 1,
    text: '',
    normalizedText: '',
    confidence: 0,
    sourceDiffIds: [],
  };
  return {
    extracted: { pageCount: 1, pages: [{ page: 1, text: '', normalizedText: '', evidence }] },
    finding: {
      id: stablePreflightId('finding', { sourceName, extraction: 'failed' }),
      source: 'rule-engine',
      status: 'review',
      severity: 'high',
      page: 1,
      evidenceIds: [evidence.id],
      description: 'PDF 네이티브 텍스트 추출에 실패해 직접 확인이 필요합니다.',
      suggestedFix: '원본 PDF를 다시 확인하거나 OCR 가능한 파일로 검수해 주세요.',
      confidence: 1,
    },
  };
}

function aiRequest(
  profile: ReturnType<typeof parseInspectionProfileJson>,
  report: PreflightReport,
  pageImages: readonly PreflightPageImage[],
  evidence = report.evidence,
  referenceContext: readonly { label: string; value: string; sourceLabel: string }[] = [],
) {
  const references = {
    diffIds: [],
    reviewItemIds: [],
    ruleIds: profile.rules.map(rule => rule.id).sort(),
  };
  const bundleBase = {
    schemaVersion: 1,
    reviewType: 'preflight',
    evidence,
    references,
  };
  return {
    schemaVersion: 1,
    promptVersion: 3,
    profileId: profile.id,
    profile,
    policy: {
      mode: 'gpt-primary-whole-document-review',
      localCandidates: [],
      referenceContext,
      localFindingsAreNonAuthoritative: true,
    },
    bundle: { ...bundleBase, bundleId: stablePreflightId('bundle', bundleBase) },
    pageImages,
  };
}

function parseReferenceContext(value: unknown): Array<{ label: string; value: string; sourceLabel: string }> {
  if (typeof value !== 'string' || !value.trim() || value.length > 100_000) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 100).flatMap(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
      const candidate = item as { label?: unknown; value?: unknown; sourceLabel?: unknown };
      const label = typeof candidate.label === 'string' ? candidate.label.normalize('NFKC').trim().slice(0, 200) : '';
      const contextValue = typeof candidate.value === 'string' ? candidate.value.normalize('NFKC').trim().slice(0, 2000) : '';
      const sourceLabel = typeof candidate.sourceLabel === 'string' ? candidate.sourceLabel.normalize('NFKC').trim().slice(0, 500) : '';
      return label && contextValue ? [{ label, value: contextValue, sourceLabel }] : [];
    });
  } catch {
    return [];
  }
}

type AiReviewEnvelope = {
  status: 'completed';
  provider?: string;
  model?: string;
  review: { schemaVersion: 1; findings: PreflightFinding[] };
};

function isAiReviewEnvelope(value: unknown): value is AiReviewEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const envelope = value as Partial<AiReviewEnvelope>;
  return envelope.status === 'completed'
    && envelope.review?.schemaVersion === 1
    && Array.isArray(envelope.review.findings);
}

async function warningFrom(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
  return typeof data?.error?.code === 'string' ? data.error.code : `ai_review.http_${response.status}`;
}

async function waitForBridgeReview(
  fetchImpl: typeof fetch,
  endpoint: string,
  jobId: string,
  signal: AbortSignal,
  reportProgress: (message: string) => void,
): Promise<AiReviewEnvelope> {
  const startedAt = Date.now();
  const timeoutMs = 30 * 60 * 1000;
  while (Date.now() - startedAt < timeoutMs) {
    if (signal.aborted) throw signal.reason ?? new DOMException('취소됨', 'AbortError');
    const response = await fetchImpl(`${endpoint}/${encodeURIComponent(jobId)}`, { signal });
    if (!response.ok) throw new Error(await warningFrom(response));
    const value = await response.json() as unknown;
    if (isAiReviewEnvelope(value)) return value;
    if (value && typeof value === 'object' && (value as { status?: unknown }).status === 'failed') {
      const code = (value as { error?: { code?: unknown } }).error?.code;
      throw new Error(typeof code === 'string' ? code : 'ai_review.upstream_error');
    }
    reportProgress((value as { status?: unknown }).status === 'processing'
      ? 'Codex Bridge가 전체 문서를 검수 중입니다.'
      : 'Codex Bridge 검수 대기 중입니다.');
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(signal.reason ?? new DOMException('취소됨', 'AbortError'));
      };
      const timer = window.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, 2_000);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  throw new Error('ai_review.timeout');
}

export function createPrintPreflightExecutor(
  dependencies: PrintPreflightExecutorDependencies = {},
): CapabilityExecutor {
  return async (input, context) => {
    const source = input.artifacts[0];
    const profileJson = String(input.parameters.profileJson ?? '').trim();
    const profile = withDefaultInspectionRules(profileJson
      ? parseInspectionProfileJson(profileJson)
      : createDefaultInspectionProfile());
    const extractText = dependencies.extractText ?? extractPdfTextWithLocalOcr;
    context.reportProgress({ completed: 0, total: 3, message: 'PDF 네이티브 텍스트 추출 중' });

    let extracted: ExtractedPdfText;
    let extractionFinding: PreflightFinding | undefined;
    try {
      extracted = await extractText(sourceBlob(source), { pdfjs: dependencies.pdfjs, signal: context.signal });
    } catch (error) {
      if (context.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
      const fallback = extractionFallback(source.name);
      extracted = fallback.extracted;
      extractionFinding = fallback.finding;
    }

    context.reportProgress({ completed: 1, total: 3, message: '로컬 검수 기준 확인 중' });
    // 추출에 실패하면 실제 페이지 수와 텍스트를 알 수 없으므로 pageScope 규칙을
    // 억지로 실행하지 않는다. 실패 자체를 review로 남겨 수동 검수로 이어지게 한다.
    const deterministicFindings = extractionFinding
      ? [extractionFinding]
      : applyOcrConfidencePolicy(deduplicateLocalFindings([
          ...runDeterministicPreflight(profile, extracted),
          ...runBasicLanguageChecks(profile, extracted),
        ]), extracted);
    let report = createDeterministicReport(
      profile,
      deterministicFindings,
      extracted.pages.map(page => page.evidence),
    );
    report = {
      ...report,
      ocrStatus: extracted.ocr?.status,
      ocrEngine: extracted.ocr?.engine,
      ocrPages: extracted.ocr?.pages,
      ocrAverageConfidence: extracted.ocr?.averageConfidence,
      ocrWarnings: extracted.ocr?.warnings,
    };

    if (input.parameters.aiReviewEnabled === true && !extractionFinding) {
      try {
        const buildPackage = dependencies.buildReviewPackage ?? buildPreflightReviewPackage;
        let reviewPackage: PreflightReviewPackage;
        context.reportProgress({ completed: 2, total: 6, message: '검수용 전체 PDF를 로컬에서 준비 중' });
        reviewPackage = await buildPackage(sourceBlob(source) as Blob & { name?: string }, extracted, {
          preset: 'small-text',
          promptVersion: 3,
          resultSchemaVersion: 1,
          signal: context.signal,
          onProgress: progress => context.reportProgress({
            completed: progress.phase === 'verify' ? 4 : progress.phase === 'compress' ? 3 : 2,
            total: 6,
            message: progress.message,
          }),
        });

        const provider = typeof input.parameters.aiReviewProvider === 'string'
          ? input.parameters.aiReviewProvider
          : 'configured';
        const request = aiRequest(
          profile,
          report,
          [],
          extracted.pages.map(page => ({ ...page.evidence, regions: undefined })),
          parseReferenceContext(input.parameters.referenceContext),
        );
        const formData = new FormData();
        formData.append('provider', provider);
        formData.append('request', JSON.stringify(request));
        formData.append('manifest', JSON.stringify(reviewPackage.manifest));
        formData.append('reviewPdf', reviewPackage.reviewPdf, 'document-review.pdf');
        formData.append('textEvidence', reviewPackage.textEvidence, 'document-text.json');
        // Codex CLI의 --image 입력은 로컬에서 렌더링한 원본 페이지를 사용한다.
        // OpenAI Responses API는 PDF 페이지 이미지를 자체 처리하므로 중복 전송하지 않는다.
        if (provider === 'codex_bridge') {
          for (const pageImage of reviewPackage.pageImages.slice(0, 24)) {
            formData.append('pageImages', pageImage.blob, pageImage.name);
          }
        }

        const fetchImpl = dependencies.fetch ?? fetch;
        const endpoint = `${dependencies.baseUrl ?? resolveAiReviewApiBaseUrl()}/ai-review/preflight-package`;
        context.reportProgress({ completed: 4, total: 6, message: '전체 문서를 AI 검수로 전달 중' });
        const response = await fetchImpl(endpoint, { method: 'POST', body: formData, signal: context.signal });
        if (!response.ok) throw new Error(await warningFrom(response));
        const initial = await response.json() as unknown;
        let envelope: AiReviewEnvelope;
        if (isAiReviewEnvelope(initial)) {
          envelope = initial;
        } else if (initial && typeof initial === 'object'
          && (initial as { status?: unknown }).status === 'queued'
          && typeof (initial as { jobId?: unknown }).jobId === 'string') {
          envelope = await waitForBridgeReview(
            fetchImpl,
            endpoint,
            (initial as { jobId: string }).jobId,
            context.signal,
            message => context.reportProgress({ completed: 5, total: 6, message }),
          );
        } else {
          throw new Error('ai_review.invalid_response');
        }
        report = {
          ...applyAiPreflightResult(report, profile, envelope),
          aiVisualPages: Array.from({ length: extracted.pageCount }, (_, index) => index + 1),
          reviewPackage: {
            packageId: reviewPackage.manifest.packageId,
            packageSha256: reviewPackage.manifest.packageSha256,
            originalBytes: reviewPackage.manifest.originalBytes,
            packagedPdfBytes: reviewPackage.manifest.packagedPdfBytes,
            combinedBytes: reviewPackage.manifest.combinedBytes,
            renderDpi: reviewPackage.manifest.renderDpi,
            jpegQuality: reviewPackage.manifest.jpegQuality,
          },
        };
        context.reportProgress({ completed: 6, total: 6, message: 'AI 전체 문서 검수 결과 확인 완료' });
      } catch (error) {
        if (context.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
        report = markAiPreflightFailed(report, error instanceof Error ? error.message : 'ai_review.upstream_error');
      }
    }

    const completedAt = dependencies.now ? dependencies.now() : Date.now();
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const outputBaseName = safeOutputBaseName(
      typeof input.parameters.outputName === 'string' ? input.parameters.outputName : '인쇄물_제작_검수_보고서',
      '인쇄물_제작_검수_보고서',
    );
    const artifact: WorkflowArtifact = {
      id: dependencies.createId ? dependencies.createId() : crypto.randomUUID(),
      kind: 'report',
      name: `${outputBaseName}.json`,
      mimeType: 'application/json',
      size: blob.size,
      blob,
      metadata: {
        operation: 'print.preflight.review',
        sourceFiles: [source.name],
        profileId: profile.id,
        pageCount: extracted.pageCount,
        passCount: report.summary.pass,
        failCount: report.summary.fail,
        reviewCount: report.summary.review,
        aiReviewStatus: report.aiReviewStatus,
      },
      createdAt: completedAt,
    };
    context.reportProgress({ completed: 3, total: 3, message: '인쇄물 제작 검수 완료' });
    return { artifacts: [artifact] };
  };
}
