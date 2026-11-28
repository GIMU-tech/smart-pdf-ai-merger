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
      } satisfies PdfCompareMetadata,
      createdAt: completedAt,
    };
    return { artifacts: [artifact] };
  };
}
