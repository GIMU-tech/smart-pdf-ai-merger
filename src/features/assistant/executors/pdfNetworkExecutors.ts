import type {
  CapabilityExecutor,
  WorkflowArtifact,
} from '../core/capabilityTypes';
import {
  comparePdfs,
  processOutlinePdf,
  type PdfProcessingClientDependencies,
} from '../../pdf/pdfProcessingClient';
import { createPdfBlobArtifact } from './pdfExecutorTypes';
import { baseNameOfFile, safeOutputBaseName } from './pdfSplitExecutor';
import {
  reviewComparisonResults,
  type ComparePageResult,
} from '../../compare/compareAiReview';
import { runWholeDocumentComparison } from '../../compare/comparisonDocumentReview';

export type PdfNetworkExecutorDependencies = PdfProcessingClientDependencies & {
  comparePollIntervalMs?: number;
  compareTimeoutMs?: number;
};

export type PdfOutlineMetadata = {
  operation: 'pdf.outline';
  sourceFile: string;
  sourceMimeType: string;
  originalName: string;
  fontsOutlined: true;
  preservesPageBoxes: true;
  illustratorCompatibility: 'pdf-based-ai';
};

export type PdfCompareMetadata = {
  operation: 'pdf.compare';
  sourceFiles: string[];
  sensitivity: number;
  resultCount: number;
  taskId: string;
  aiReviewStatus: 'completed' | 'skipped' | 'failed';
  aiSuppressedCount: number;
  wholeDocumentAiStatus?: 'completed' | 'skipped' | 'failed';
  wholeDocumentAiProvider?: string;
  wholeDocumentAiModel?: string;
  wholeDocumentAiFindingCount?: number;
};

function sourceFile(artifact: WorkflowArtifact): File {
  if (!artifact.blob) throw new Error(`PDF artifact에 Blob이 없습니다: ${artifact.id}`);
  return new File([artifact.blob], artifact.name, { type: artifact.mimeType || 'application/pdf' });
}

function outlineFileName(sourceName: string, outputName: unknown): string {
  const baseName = safeOutputBaseName(
    typeof outputName === 'string' ? outputName : baseNameOfFile(sourceName),
    '출력문서',
  );
  return `(인쇄용)${baseName}.pdf`;
}

export function createPdfOutlineExecutor(
  dependencies: PdfNetworkExecutorDependencies = {},
): CapabilityExecutor {
  return async (input, context) => {
    const source = input.artifacts[0];
    const file = sourceFile(source);
    context.reportProgress({ completed: 0, total: 1, message: '인쇄용 PDF 변환 중' });
    const result = await processOutlinePdf(file, context.signal, dependencies);
    const artifact = createPdfBlobArtifact<PdfOutlineMetadata>(
      outlineFileName(source.name, input.parameters.outputName),
      result.blob,
      {
        operation: 'pdf.outline',
        sourceFile: source.name,
        sourceMimeType: source.mimeType,
        originalName: result.originalName,
        fontsOutlined: true,
        preservesPageBoxes: true,
        illustratorCompatibility: 'pdf-based-ai',
      },
    );
    context.reportProgress({ completed: 1, total: 1, message: '인쇄용 PDF 변환 완료' });
    return { artifacts: [artifact] };
  };
}

export function createPdfCompareExecutor(
  dependencies: PdfNetworkExecutorDependencies = {},
): CapabilityExecutor {
  return async (input, context) => {
    const files = input.artifacts.map(sourceFile);
    const sensitivity = typeof input.parameters.sensitivity === 'number'
      ? input.parameters.sensitivity
      : 50;
    const timeoutMs = typeof input.parameters.timeoutMs === 'number'
      ? input.parameters.timeoutMs
      : dependencies.compareTimeoutMs;

    if (input.parameters.wholeDocumentAiEnabled === true) {
      context.reportProgress({ completed: 0, total: 1, message: '대지 위치를 맞추고 GPT 전체 비교를 준비하는 중' });
      let wholeDocumentAi: Awaited<ReturnType<typeof runWholeDocumentComparison>> | null = null;
      let wholeDocumentAiWarning: string | null = null;
      try {
        wholeDocumentAi = await runWholeDocumentComparison({
          beforeFile: files[0],
          afterFile: files[1],
          provider: input.parameters.wholeDocumentAiProvider === 'openai'
            ? 'openai'
            : input.parameters.wholeDocumentAiProvider === 'configured'
              ? 'configured'
              : 'codex_bridge',
          signal: context.signal,
          onProgress: message => context.reportProgress({ completed: 0, total: 1, message }),
        }, {
          baseUrl: dependencies.baseUrl,
          fetch: dependencies.fetch,
          sleep: dependencies.sleep,
        });
      } catch (error) {
        if (context.signal.aborted) throw error;
        wholeDocumentAiWarning = error instanceof Error ? error.message : 'AI 전체 비교에 실패했습니다.';
      }

      context.reportProgress({ completed: 1, total: 1, message: wholeDocumentAi ? 'GPT 전체 비교 보고서 완료' : 'GPT 전체 비교 실패' });
      const completedAt = (dependencies.now ?? Date.now)();
      const report = {
        schemaVersion: 3,
        operation: 'pdf.compare',
        sourceFiles: files.map(file => file.name),
        sensitivity,
        taskId: null,
        completedAt: new Date(completedAt).toISOString(),
        results: [],
        resolvedReviewItems: [],
        resolvedResults: [],
        evidence: [],
        aiReview: { status: 'skipped', suppressedCount: 0 },
        wholeDocumentAi: wholeDocumentAi ? {
          status: wholeDocumentAi.status,
          provider: wholeDocumentAi.provider,
          model: wholeDocumentAi.model,
          reasoningEffort: wholeDocumentAi.reasoningEffort,
          findings: wholeDocumentAi.findings,
          alignmentSuppressedCount: wholeDocumentAi.alignmentSuppressedCount,
          usage: wholeDocumentAi.usage,
          packageSummary: wholeDocumentAi.packageSummary,
        } : { status: 'failed', warning: wholeDocumentAiWarning },
      };
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const outputBaseName = safeOutputBaseName(
        typeof input.parameters.outputName === 'string' ? input.parameters.outputName : 'PDF_비교_보고서',
        'PDF_비교_보고서',
      );
      const artifact: WorkflowArtifact = {
        id: crypto.randomUUID(),
        kind: 'report',
        name: `${outputBaseName}.json`,
        mimeType: 'application/json',
        size: blob.size,
        blob,
        metadata: {
          operation: 'pdf.compare',
          sourceFiles: files.map(file => file.name),
          sensitivity,
          resultCount: 0,
          taskId: '',
          aiReviewStatus: 'skipped',
          aiSuppressedCount: 0,
          wholeDocumentAiStatus: wholeDocumentAi ? 'completed' : 'failed',
          wholeDocumentAiProvider: wholeDocumentAi?.provider,
          wholeDocumentAiModel: wholeDocumentAi?.model,
          wholeDocumentAiFindingCount: wholeDocumentAi?.findings.length ?? 0,
        } satisfies PdfCompareMetadata,
        createdAt: completedAt,
      };
      return { artifacts: [artifact] };
    }

    const result = await comparePdfs<ComparePageResult>({
      fileA: files[0],
      fileB: files[1],
      sensitivity,
      timeoutMs,
      pollIntervalMs: dependencies.comparePollIntervalMs,
      signal: context.signal,
      onProgress: progress => context.reportProgress({
        completed: progress.pollCount,
        message: progress.message,
      }),
    }, dependencies);

    context.reportProgress({ completed: 1, total: 2, message: '결정론적 비교 완료' });
    const reviewed = await reviewComparisonResults(result.results, {
      enabled: input.parameters.aiReviewEnabled === true,
      policy: input.parameters.aiReviewPolicy === 'balanced' ? 'balanced' : 'false-positive-first',
      baseUrl: dependencies.baseUrl,
      fetch: dependencies.fetch,
      signal: context.signal,
    });
    context.reportProgress({ completed: 2, total: 2, message: reviewed.aiReview.status === 'completed'
        ? 'AI 판정 보강 완료'
        : '기본 비교 보고서 완료' });

    const completedAt = (dependencies.now ?? Date.now)();
    const report = {
      schemaVersion: 2,
      operation: 'pdf.compare',
      sourceFiles: files.map(file => file.name),
      sensitivity,
      taskId: result.taskId ?? null,
      completedAt: new Date(completedAt).toISOString(),
      results: reviewed.deterministicResults,
      resolvedReviewItems: reviewed.resolvedResults.flatMap(page => page.reviewItems ?? []),
      resolvedResults: reviewed.resolvedResults,
      evidence: reviewed.evidence,
      aiReview: reviewed.aiReview,
      wholeDocumentAi: { status: 'skipped' },
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const outputBaseName = safeOutputBaseName(
      typeof input.parameters.outputName === 'string' ? input.parameters.outputName : 'PDF_비교_보고서',
      'PDF_비교_보고서',
    );
    const artifact: WorkflowArtifact = {
      id: crypto.randomUUID(),
      kind: 'report',
      name: `${outputBaseName}.json`,
      mimeType: 'application/json',
      size: blob.size,
      blob,
      metadata: {
        operation: 'pdf.compare',
        sourceFiles: files.map(file => file.name),
        sensitivity,
        resultCount: reviewed.deterministicResults.length,
        taskId: result.taskId ?? '',
        aiReviewStatus: reviewed.aiReview.status,
        aiSuppressedCount: reviewed.aiReview.suppressedCount,
        wholeDocumentAiStatus: 'skipped',
        wholeDocumentAiFindingCount: 0,
      } satisfies PdfCompareMetadata,
      createdAt: completedAt,
    };
    return { artifacts: [artifact] };
  };
}
