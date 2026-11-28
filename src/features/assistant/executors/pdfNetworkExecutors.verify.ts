import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { WorkflowArtifact, WorkflowPlan, WorkflowStep } from '../core/capabilityTypes';
import { comparePdfs } from '../../pdf/pdfProcessingClient';
import { InMemoryArtifactRepository } from '../workflow/artifactRepository';
import { createDefaultExecutorCatalog } from '../workflow/executorCatalog';
import { WorkflowRunner } from '../workflow/workflowRunner';

function pdfArtifact(id: string, name: string): WorkflowArtifact {
  const blob = new Blob([`source:${name}`], { type: 'application/pdf' });
  return {
    id,
    kind: 'file',
    name,
    mimeType: 'application/pdf',
    size: blob.size,
    blob,
    metadata: {},
    createdAt: 1,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function step(
  id: string,
  capabilityId: WorkflowStep['capabilityId'],
  inputArtifactIds: string[],
  parameters: WorkflowStep['parameters'] = {},
): WorkflowStep {
  return {
    id,
    capabilityId,
    executionMode: 'automatic',
    status: 'pending',
    dependsOn: [],
    inputArtifactIds,
    outputArtifactIds: [],
    parameters,
  };
}

const sourceA = pdfArtifact('source-a', 'original.ai');
const sourceB = pdfArtifact('source-b', 'revised.pdf');
const outlinedBytes = new TextEncoder().encode('%PDF-outline-result');
const outlinedBase64 = btoa(String.fromCharCode(...outlinedBytes));
let now = 0;
const progressMessages: string[] = [];
const fetchCalls: string[] = [];
const fetchMock: typeof fetch = async input => {
  const url = String(input);
  fetchCalls.push(url);
  if (url.endsWith('/process-outline')) {
    return jsonResponse({
      success: true,
      fileName: 'server-output.pdf',
      originalName: 'original',
      fileData: outlinedBase64,
    });
  }
  if (url.endsWith('/compare-pdfs')) return jsonResponse({ success: true, taskId: 'task-complete' });
  if (url.endsWith('/compare-status/task-complete')) {
    return jsonResponse({
      success: true,
      status: 'completed',
      result: { success: true, results: [{ page: 1, diffs: [{ type: 'text_modified' }] }] },
    });
  }
  return jsonResponse({ success: false, error: 'unexpected URL' }, 404);
};
const dependencies = {
  baseUrl: 'https://pdf.test',
  fetch: fetchMock,
  now: () => now,
  sleep: async (milliseconds: number, signal: AbortSignal) => {
    if (signal.aborted) throw signal.reason;
    now += milliseconds;
  },
  comparePollIntervalMs: 5,
};

const catalog = createDefaultExecutorCatalog(dependencies);
assert.ok(catalog.get('pdf.outline'), 'pdf.outline must be registered in the default executor catalog');
assert.ok(catalog.get('pdf.compare'), 'pdf.compare must be registered in the default executor catalog');

const repository = new InMemoryArtifactRepository([sourceA, sourceB]);
const workflow: WorkflowPlan = {
  id: 'pdf-network-workflow',
  version: 1,
  conversationId: 'verify',
  userIntent: 'outline and compare PDFs',
  summary: 'PDF network executor verification',
  status: 'ready',
  steps: [
    step('outline', 'pdf.outline', [sourceA.id], { outputName: '인쇄본' }),
    step('compare', 'pdf.compare', [sourceA.id, sourceB.id], {
      outputName: '비교결과',
      sensitivity: 72,
      timeoutMs: 1000,
    }),
  ],
  unsupportedRequests: [],
  createdAt: 1,
  updatedAt: 1,
};
const runResult = await new WorkflowRunner({
  artifacts: repository,
  executors: catalog,
  onEvent: event => {
    if (event.type === 'step.progress' && event.progress.message) {
      progressMessages.push(event.progress.message);
    }
  },
}).run(workflow);

assert.equal(runResult.workflow.status, 'completed');
assert.equal(runResult.artifacts.length, 2);
const outlineArtifact = runResult.artifacts.find(artifact => artifact.sourceStepId === 'outline')!;
assert.equal(outlineArtifact.name, '(인쇄용)인쇄본.pdf');
assert.equal(outlineArtifact.mimeType, 'application/pdf');
assert.deepEqual(new Uint8Array(await outlineArtifact.blob!.arrayBuffer()), outlinedBytes);
assert.equal(outlineArtifact.metadata.sourceFile, 'original.ai');
assert.equal(outlineArtifact.metadata.fontsOutlined, true);
assert.equal(outlineArtifact.metadata.preservesPageBoxes, true);
assert.equal(outlineArtifact.metadata.illustratorCompatibility, 'pdf-based-ai');

const reportArtifact = runResult.artifacts.find(artifact => artifact.sourceStepId === 'compare')!;
assert.equal(reportArtifact.kind, 'report');
assert.equal(reportArtifact.name, '비교결과.json');
assert.equal(reportArtifact.mimeType, 'application/json');
const report = JSON.parse(await reportArtifact.blob!.text());
assert.deepEqual(report.sourceFiles, ['original.ai', 'revised.pdf']);
assert.equal(report.sensitivity, 72);
assert.equal(report.results[0].page, 1);
assert.equal(report.schemaVersion, 2);
assert.equal(report.aiReview.status, 'skipped');
assert.deepEqual(report.resolvedResults, report.results);
assert.deepEqual(fetchCalls, [
  'https://pdf.test/process-outline',
  'https://pdf.test/compare-pdfs',
  'https://pdf.test/compare-status/task-complete',
]);
assert.ok(progressMessages.includes('PDF 구조/텍스트/이미지 차이 분석 중'));

const failureFetch: typeof fetch = async input => (
  String(input).endsWith('/compare-pdfs')
    ? jsonResponse({ success: true, taskId: 'task-failed' })
    : jsonResponse({ success: true, status: 'failed', error: '비교 엔진 실패' })
);
await assert.rejects(comparePdfs({
  fileA: new File([sourceA.blob!], sourceA.name),
  fileB: new File([sourceB.blob!], sourceB.name),
  signal: new AbortController().signal,
}, {
  baseUrl: 'https://pdf.test',
  fetch: failureFetch,
  sleep: async () => undefined,
}), /비교 엔진 실패/);

const cancelController = new AbortController();
await assert.rejects(comparePdfs({
  fileA: new File([sourceA.blob!], sourceA.name),
  fileB: new File([sourceB.blob!], sourceB.name),
  signal: cancelController.signal,
}, {
  baseUrl: 'https://pdf.test',
  fetch: async input => (
    String(input).endsWith('/compare-pdfs')
      ? jsonResponse({ success: true, taskId: 'task-cancel' })
      : jsonResponse({ success: true, status: 'running' })
  ),
  sleep: async (_milliseconds, signal) => {
    cancelController.abort();
    throw signal.reason;
  },
}), (error: unknown) => error instanceof DOMException && error.name === 'AbortError');

let timeoutNow = 0;
await assert.rejects(comparePdfs({
  fileA: new File([sourceA.blob!], sourceA.name),
  fileB: new File([sourceB.blob!], sourceB.name),
  signal: new AbortController().signal,
  timeoutMs: 10,
  pollIntervalMs: 10,
}, {
  baseUrl: 'https://pdf.test',
  fetch: async () => jsonResponse({ success: true, taskId: 'task-timeout' }),
  now: () => timeoutNow,
  sleep: async milliseconds => { timeoutNow += milliseconds; },
}), /비교 시간이 너무 오래 걸려/);

for (const moduleName of ['pdfNetworkExecutors.ts', '../../pdf/pdfProcessingClient.ts']) {
  const source = readFileSync(new URL(moduleName, import.meta.url), 'utf8');
  assert.doesNotMatch(source, /showSaveFilePicker|createElement\(['"]a['"]\)|\.click\(/, `${moduleName} must not download artifacts`);
}

console.log('pdfNetworkExecutors.verify: outline decode, compare complete/fail/cancel/timeout, catalog runner, and no-download contract ok');
