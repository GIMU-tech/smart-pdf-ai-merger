import type {
  CapabilityExecutor,
  CapabilityId,
  WorkflowArtifact,
} from '../core/capabilityTypes';
import { executePdfMerge } from '../executors/pdfMergeExecutor';
import { executePdfSplit } from '../executors/pdfSplitExecutor';
import type { PdfSourceFile } from '../executors/pdfExecutorTypes';
import {
  createImageResizeExecutor,
  createImageSplitExecutor,
  createImageStitchExecutor,
  createHtmlCollectExecutor,
} from '../executors/imageExecutors';
import { createVideoToGifExecutor } from '../executors/videoGifExecutor';
import {
  createPdfCompareExecutor,
  createPdfOutlineExecutor,
  type PdfNetworkExecutorDependencies,
} from '../executors/pdfNetworkExecutors';
import { createPrintPreflightExecutor } from '../executors/printPreflightExecutor';

export type ExecutorCatalog = {
  get: (capabilityId: string) => CapabilityExecutor | undefined;
};

export class InMemoryExecutorCatalog implements ExecutorCatalog {
  private readonly executors = new Map<string, CapabilityExecutor>();

  constructor(entries: readonly (readonly [string, CapabilityExecutor])[] = []) {
    for (const [capabilityId, executor] of entries) this.register(capabilityId, executor);
  }

  register(capabilityId: string, executor: CapabilityExecutor): void {
    this.executors.set(capabilityId, executor);
  }

  get(capabilityId: string): CapabilityExecutor | undefined {
    return this.executors.get(capabilityId);
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
}

function pdfSourceFile(artifact: WorkflowArtifact): PdfSourceFile {
  if (!artifact.blob) throw new Error(`PDF artifact에 Blob이 없습니다: ${artifact.id}`);
  return new File([artifact.blob], artifact.name, { type: artifact.mimeType || 'application/pdf' });
}

const pdfMergeAdapter: CapabilityExecutor = async (input, context) => {
  throwIfAborted(context.signal);
  context.reportProgress({ completed: 0, total: 1, message: 'PDF 병합 중' });
  const result = await executePdfMerge({
    files: input.artifacts.map(pdfSourceFile),
    outputName: typeof input.parameters.outputName === 'string' ? input.parameters.outputName : undefined,
  });
  throwIfAborted(context.signal);
  context.reportProgress({ completed: 1, total: 1, message: 'PDF 병합 완료' });
  return { artifacts: [result.artifact] };
};

const pdfSplitAdapter: CapabilityExecutor = async (input, context) => {
  throwIfAborted(context.signal);
  context.reportProgress({ completed: 0, total: 1, message: 'PDF 분리 중' });
  const result = await executePdfSplit({
    file: pdfSourceFile(input.artifacts[0]),
    outputName: typeof input.parameters.outputName === 'string' ? input.parameters.outputName : undefined,
    nameRule: typeof input.parameters.nameRule === 'string' ? input.parameters.nameRule : undefined,
  });
  throwIfAborted(context.signal);
  context.reportProgress({ completed: 1, total: 1, message: 'PDF 분리 완료' });
  return { artifacts: result.artifacts };
};

export function createDefaultExecutorCatalog(
  dependencies: PdfNetworkExecutorDependencies = {},
): InMemoryExecutorCatalog {
  return new InMemoryExecutorCatalog([
    ['pdf.merge' satisfies CapabilityId, pdfMergeAdapter],
    ['pdf.split' satisfies CapabilityId, pdfSplitAdapter],
    ['pdf.outline' satisfies CapabilityId, createPdfOutlineExecutor(dependencies)],
    ['pdf.compare' satisfies CapabilityId, createPdfCompareExecutor(dependencies)],
    ['print.preflight.review' satisfies CapabilityId, createPrintPreflightExecutor(dependencies)],
    ['image.resize' satisfies CapabilityId, createImageResizeExecutor()],
    ['image.stitch' satisfies CapabilityId, createImageStitchExecutor()],
    ['image.split' satisfies CapabilityId, createImageSplitExecutor()],
    ['html.collect' satisfies CapabilityId, createHtmlCollectExecutor()],
    ['video.toGif' satisfies CapabilityId, createVideoToGifExecutor()],
  ]);
}
