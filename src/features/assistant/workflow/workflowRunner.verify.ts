import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import type {
  CapabilityExecutor,
  CapabilityId,
  ExecutionMode,
  WorkflowArtifact,
  WorkflowPlan,
  WorkflowStep,
} from '../core/capabilityTypes';
import { InMemoryArtifactRepository } from './artifactRepository';
import { InMemoryExecutorCatalog } from './executorCatalog';
import type { WorkflowEvent } from './workflowEvents';
import { WorkflowRunner } from './workflowRunner';

let nextId = 0;

async function pdfArtifact(name: string, pageCount = 1): Promise<WorkflowArtifact> {
  const document = await PDFDocument.create();
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) document.addPage([400, 600]);
  const blob = new Blob([await document.save()], { type: 'application/pdf' });
  return {
    id: `input-${++nextId}`,
    kind: 'file',
    name,
    mimeType: 'application/pdf',
    size: blob.size,
    blob,
    metadata: {},
    createdAt: 1,
  };
}

function step(
  id: string,
  capabilityId: CapabilityId,
  options: {
    mode?: ExecutionMode;
    dependsOn?: string[];
    inputArtifactIds?: string[];
    parameters?: WorkflowStep['parameters'];
  } = {},
): WorkflowStep {
  return {
    id,
    capabilityId,
    executionMode: options.mode ?? 'automatic',
    status: 'pending',
    dependsOn: options.dependsOn ?? [],
    inputArtifactIds: options.inputArtifactIds ?? [],
    outputArtifactIds: [],
    parameters: options.parameters ?? {},
  };
}

function plan(
  steps: WorkflowStep[],
  unsupportedRequests: WorkflowPlan['unsupportedRequests'] = [],
): WorkflowPlan {
  return {
    id: `workflow-${++nextId}`,
    version: 1,
    conversationId: 'verify',
    userIntent: 'workflow runner verification',
    summary: 'verify',
    status: 'ready',
    steps,
    unsupportedRequests,
    createdAt: 1,
    updatedAt: 1,
  };
}

function outputArtifact(id: string, source: WorkflowArtifact): WorkflowArtifact {
  return {
    ...source,
    id,
    name: `${id}.pdf`,
    sourceStepId: undefined,
  };
}

function imageArtifact(id: string, name = `${id}.png`): WorkflowArtifact {
  const blob = new Blob([id], { type: 'image/png' });
  return {
    id,
    kind: 'file',
    name,
    mimeType: 'image/png',
    size: blob.size,
    blob,
    metadata: {},
    createdAt: 1,
  };
}

function reportArtifact(id: string): WorkflowArtifact {
  const blob = new Blob(['{}'], { type: 'application/json' });
  return {
    id,
    kind: 'report',
    name: `${id}.json`,
    mimeType: 'application/json',
    size: blob.size,
    blob,
    metadata: {},
    createdAt: 1,
  };
}

// Actual PDF executor adapters: explicit inputs -> merge output -> dependency input -> split outputs.
{
  const first = await pdfArtifact('first.pdf', 2);
  const second = await pdfArtifact('second.pdf', 1);
  const repository = new InMemoryArtifactRepository([first, second]);
  const events: WorkflowEvent[] = [];
  const runner = new WorkflowRunner({ artifacts: repository, onEvent: event => events.push(event) });
  const result = await runner.run(plan([
    step('merge', 'pdf.merge', {
      inputArtifactIds: [first.id, second.id],
      parameters: { outputName: 'merged' },
    }),
    step('split', 'pdf.split', {
      dependsOn: ['merge'],
      parameters: { outputName: 'page', nameRule: '{name}_{page0}' },
    }),
  ]));

  assert.equal(result.workflow.status, 'completed');
  assert.equal(result.workflow.steps[0].outputArtifactIds.length, 1);
  assert.equal(result.workflow.steps[1].outputArtifactIds.length, 3);
  assert.equal(result.artifacts.length, 4);
  const mergeOutput = repository.get(result.workflow.steps[0].outputArtifactIds[0])!;
  assert.equal(mergeOutput.sourceStepId, 'merge');
  assert.equal((await PDFDocument.load(await mergeOutput.blob!.arrayBuffer())).getPageCount(), 3);
  for (const id of result.workflow.steps[1].outputArtifactIds) {
    const artifact = repository.get(id)!;
    assert.equal(artifact.sourceStepId, 'split');
    assert.equal((await PDFDocument.load(await artifact.blob!.arrayBuffer())).getPageCount(), 1);
  }
  assert.ok(events.some(event => event.type === 'step.progress'));
  assert.equal(events.at(-1)?.type, 'job.completed');
}

// A failed dependency skips its child, while an independent automatic step still runs.
{
  const first = await pdfArtifact('a.pdf');
  const second = await pdfArtifact('b.pdf');
  const repository = new InMemoryArtifactRepository([first, second]);
  let childCalls = 0;
  let independentCalls = 0;
  const fail: CapabilityExecutor = async () => { throw new Error('intentional failure'); };
  const child: CapabilityExecutor = async () => {
    childCalls++;
    return { artifacts: [] };
  };
  const independent: CapabilityExecutor = async input => {
    independentCalls++;
    return { artifacts: [outputArtifact('independent-output', input.artifacts[0])] };
  };
  const executors = new InMemoryExecutorCatalog([
    ['pdf.merge', fail],
    ['pdf.split', child],
    ['pdf.outline', independent],
  ]);
  const result = await new WorkflowRunner({ artifacts: repository, executors }).run(plan([
    step('failure', 'pdf.merge', { inputArtifactIds: [first.id, second.id] }),
    step('dependent', 'pdf.split', { dependsOn: ['failure'] }),
    step('independent', 'pdf.outline', { inputArtifactIds: [first.id] }),
  ]));

  assert.equal(result.workflow.status, 'partial');
  assert.equal(result.workflow.steps.find(item => item.id === 'failure')?.status, 'failed');
  assert.equal(result.workflow.steps.find(item => item.id === 'dependent')?.status, 'skipped');
  assert.equal(result.workflow.steps.find(item => item.id === 'independent')?.status, 'completed');
  assert.equal(childCalls, 0);
  assert.equal(independentCalls, 1);
}

// Registry mode wins over the plan's spoofed automatic mode and creates a checkpoint.
{
  const input = await pdfArtifact('inspect.pdf');
  const repository = new InMemoryArtifactRepository([input]);
  const result = await new WorkflowRunner({ artifacts: repository }).run(plan([
    step('inspect', 'file.inspect', { mode: 'automatic', inputArtifactIds: [input.id] }),
    step('after', 'pdf.outline', { dependsOn: ['inspect'] }),
  ]));

  assert.equal(result.workflow.status, 'waiting_manual');
  assert.equal(result.workflow.steps[0].status, 'waiting_manual');
  assert.equal(result.workflow.steps[1].status, 'pending');
  assert.equal(result.checkpoint?.waitingStepId, 'inspect');
  assert.deepEqual(result.checkpoint?.artifactIds, [input.id]);
  assert.deepEqual(result.checkpoint?.remainingStepIds, ['after']);
  assert.equal(result.workflow.steps[0].handoff?.target.targetTab, 'illustrator');
}

// A terminal manual capability with no declared outputs can resume without inventing an artifact.
{
  const input = await pdfArtifact('inspect-only.pdf');
  const repository = new InMemoryArtifactRepository([input]);
  const runner = new WorkflowRunner({ artifacts: repository });
  const waiting = await runner.run(plan([
    step('inspect-only', 'file.inspect', { inputArtifactIds: [input.id] }),
  ]));
  const resumed = await runner.resume({
    workflow: waiting.workflow,
    checkpoint: waiting.checkpoint!,
    manualArtifacts: [],
  });
  assert.equal(resumed.workflow.status, 'completed');
  assert.deepEqual(resumed.workflow.steps[0].outputArtifactIds, []);
  assert.equal(resumed.workflow.steps[0].handoff?.status, 'completed');
}

// Manual image.split results become the waiting step output; resume runs only later pending steps.
{
  const input = imageArtifact('source-image');
  const repository = new InMemoryArtifactRepository([input]);
  let resizeCalls = 0;
  let stitchCalls = 0;
  const resize: CapabilityExecutor = async () => {
    resizeCalls++;
    return { artifacts: [imageArtifact(`resized-${resizeCalls}`)] };
  };
  const stitch: CapabilityExecutor = async request => {
    stitchCalls++;
    assert.equal(request.artifacts.length, 2, 'manual split outputs must feed the following step');
    return { artifacts: [imageArtifact('stitched-output')] };
  };
  const events: WorkflowEvent[] = [];
  const runner = new WorkflowRunner({
    artifacts: repository,
    executors: new InMemoryExecutorCatalog([
      ['image.resize', resize],
      ['image.stitch', stitch],
    ]),
    onEvent: event => events.push(event),
  });
  const waiting = await runner.run(plan([
    step('resize-image', 'image.resize', {
      inputArtifactIds: [input.id],
      parameters: { width: 860 },
    }),
    step('choose-cuts', 'image.split', {
      dependsOn: ['resize-image'],
      parameters: { strategy: 'manual', maxPixels: 1200, axis: 'vertical' },
    }),
    step('stitch-parts', 'image.stitch', {
      dependsOn: ['choose-cuts'],
      parameters: { direction: 'vertical', width: 860 },
    }),
  ]));

  assert.equal(waiting.workflow.status, 'waiting_manual');
  assert.equal(resizeCalls, 1);
  assert.equal(waiting.checkpoint?.waitingStepId, 'choose-cuts');
  await assert.rejects(runner.resume({
    workflow: waiting.workflow,
    checkpoint: waiting.checkpoint!,
    manualArtifacts: [],
  }), /결과 artifact가 없습니다/);
  const manualArtifacts = [imageArtifact('manual-part-1'), imageArtifact('manual-part-2')];
  const resumed = await runner.resume({
    workflow: waiting.workflow,
    checkpoint: waiting.checkpoint!,
    manualArtifacts,
  });

  assert.equal(resumed.workflow.status, 'completed');
  assert.equal(resizeCalls, 1, 'completed automatic steps must not run again during resume');
  assert.equal(stitchCalls, 1);
  assert.deepEqual(
    resumed.workflow.steps.find(item => item.id === 'choose-cuts')?.outputArtifactIds,
    manualArtifacts.map(artifact => artifact.id),
  );
  assert.equal(repository.get('manual-part-1')?.sourceStepId, 'choose-cuts');
  assert.equal(resumed.workflow.steps.find(item => item.id === 'choose-cuts')?.handoff?.status, 'completed');
  assert.ok(events.some(event => event.type === 'step.completed' && event.stepId === 'choose-cuts'));
}

// AbortSignal cancels a running executor and marks unfinished steps cancelled.
{
  const input = await pdfArtifact('cancel.pdf');
  const repository = new InMemoryArtifactRepository([input]);
  const cancellable: CapabilityExecutor = async (_input, context) => new Promise((_resolve, reject) => {
    const rejectAbort = () => reject(new DOMException('cancelled', 'AbortError'));
    if (context.signal.aborted) rejectAbort();
    else context.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  const controller = new AbortController();
  const running = new WorkflowRunner({
    artifacts: repository,
    executors: new InMemoryExecutorCatalog([['pdf.outline', cancellable]]),
  }).run(plan([step('cancel-me', 'pdf.outline', { inputArtifactIds: [input.id] })]), controller.signal);
  queueMicrotask(() => controller.abort());
  const result = await running;
  assert.equal(result.workflow.status, 'cancelled');
  assert.equal(result.workflow.steps[0].status, 'cancelled');
}

// Dependency outputs are narrowed to the target descriptor, so HTML reports do not enter image executors.
{
  let resizeInputs: readonly WorkflowArtifact[] = [];
  const collect: CapabilityExecutor = async () => ({
    artifacts: [imageArtifact('collected-image'), reportArtifact('collection-report')],
  });
  const resize: CapabilityExecutor = async input => {
    resizeInputs = input.artifacts;
    return { artifacts: [imageArtifact('resized-image')] };
  };
  const result = await new WorkflowRunner({
    executors: new InMemoryExecutorCatalog([
      ['html.collect', collect],
      ['image.resize', resize],
    ]),
  }).run(plan([
    step('collect', 'html.collect', { parameters: { htmlText: '<img src="one.png">' } }),
    step('resize', 'image.resize', { dependsOn: ['collect'], parameters: { width: 860 } }),
  ]));

  assert.equal(result.workflow.status, 'completed');
  assert.deepEqual(resizeInputs.map(artifact => artifact.id), ['collected-image']);
  assert.ok(result.artifacts.some(artifact => artifact.id === 'collection-report'));
}

// Unsupported requests keep an otherwise successful workflow partial.
{
  const input = await pdfArtifact('partial.pdf');
  const repository = new InMemoryArtifactRepository([input]);
  const outline: CapabilityExecutor = async request => ({
    artifacts: [outputArtifact('outlined', request.artifacts[0])],
  });
  const events: WorkflowEvent[] = [];
  const result = await new WorkflowRunner({
    artifacts: repository,
    executors: new InMemoryExecutorCatalog([['pdf.outline', outline]]),
    onEvent: event => events.push(event),
  }).run(plan([
    step('outline', 'pdf.outline', { inputArtifactIds: [input.id] }),
  ], [{
    description: '이메일 전송',
    requestedCapabilityId: 'email.send',
    reason: '현재 지원하지 않습니다.',
  }]));

  assert.equal(result.workflow.status, 'partial');
  assert.equal(events.at(-1)?.type, 'job.partial');
}

// A model-invented capability is blocked before any executor lookup/call.
{
  let calls = 0;
  const executors = new InMemoryExecutorCatalog([['model.invented', async () => {
    calls++;
    return { artifacts: [] };
  }]]);
  const invented = step('invented', 'pdf.merge');
  invented.capabilityId = 'model.invented' as CapabilityId;
  const result = await new WorkflowRunner({ executors }).run(plan([invented]));
  assert.equal(result.workflow.status, 'failed');
  assert.equal(result.workflow.steps[0].status, 'failed');
  assert.equal(result.workflow.steps[0].error?.code, 'capability.not_registered');
  assert.equal(calls, 0);
}

console.log('workflowRunner.verify: PDF chain, filtered artifacts, outputless manual resume, partial state, cancellation, and registry blocking ok');
