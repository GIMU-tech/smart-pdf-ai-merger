import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { getCapability } from '../capabilities/capabilityRegistry';
import type { CapabilityId, WorkflowArtifact, WorkflowPlan, WorkflowStep } from '../core/capabilityTypes';
import { exportVideoGifInMemory, type VideoGifFetch } from '../../gif-studio/video/videoGifClient';
import { InMemoryArtifactRepository } from '../workflow/artifactRepository';
import { createDefaultExecutorCatalog, InMemoryExecutorCatalog } from '../workflow/executorCatalog';
import { WorkflowRunner } from '../workflow/workflowRunner';
import {
  createHtmlCollectExecutor,
  createImageSplitExecutor,
  type WorkflowImageProcessor,
} from './imageExecutors';
import { createVideoToGifExecutor } from './videoGifExecutor';

let sequence = 0;

function artifact(id: string, name: string, mimeType: string, contents: string): WorkflowArtifact {
  const blob = new Blob([contents], { type: mimeType });
  return { id, kind: 'file', name, mimeType, size: blob.size, blob, metadata: {}, createdAt: 1 };
}

function step(capabilityId: CapabilityId, inputArtifactIds: string[], parameters: WorkflowStep['parameters']): WorkflowStep {
  return {
    id: `step-${++sequence}`,
    capabilityId,
    executionMode: 'hybrid',
    status: 'pending',
    dependsOn: [],
    inputArtifactIds,
    outputArtifactIds: [],
    parameters,
  };
}

function plan(workflowStep: WorkflowStep): WorkflowPlan {
  return {
    id: `workflow-${++sequence}`,
    version: 1,
    conversationId: 'hybrid-verify',
    userIntent: workflowStep.capabilityId,
    summary: 'hybrid capability verification',
    status: 'ready',
    steps: [workflowStep],
    unsupportedRequests: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

async function zipBlob(entries: Readonly<Record<string, string>>): Promise<Blob> {
  const zip = new JSZip();
  for (const [name, contents] of Object.entries(entries)) zip.file(name, contents);
  return new Blob([await zip.generateAsync({ type: 'uint8array' })], { type: 'application/zip' });
}

const image = artifact('image-input', 'long.png', 'image/png', 'source-image');

// Hybrid predicates are conservative: only complete automatic inputs bypass handoff.
{
  const split = getCapability('image.split')!;
  const html = getCapability('html.collect')!;
  const video = getCapability('video.toGif')!;
  const gif = getCapability('gif.create')!;
  assert.equal(split.requiresHandoff?.({ artifacts: [image], parameters: { strategy: 'fixed' } }), false);
  assert.equal(split.requiresHandoff?.({ artifacts: [image], parameters: { strategy: 'manual' } }), true);
  assert.equal(html.requiresHandoff?.({ artifacts: [], parameters: { htmlText: '<img src="a.png">' } }), false);
  assert.equal(html.requiresHandoff?.({ artifacts: [], parameters: {} }), true);
  assert.equal(video.requiresHandoff?.({ artifacts: [], parameters: { startSeconds: 0, endSeconds: 1 } }), false);
  assert.equal(video.requiresHandoff?.({ artifacts: [], parameters: {} }), true);
  assert.equal(gif.requiresHandoff?.({ artifacts: [image], parameters: {} }), true);
}

// Fixed split executes through /image-process-compatible in-memory processing; manual still waits.
{
  const calls: Array<{ operation: string; strategy: unknown; signal?: AbortSignal }> = [];
  const processor: WorkflowImageProcessor = async (operation, _files, options, _html, signal) => {
    calls.push({ operation, strategy: 'strategy' in options ? options.strategy : undefined, signal });
    return {
      success: true,
      zipBlob: await zipBlob({
        'manifest.json': '{"operation":"split","count":2}',
        'parts/001.png': 'part-one',
        'parts/002.png': 'part-two',
      }),
    };
  };
  const repository = new InMemoryArtifactRepository([image]);
  const executors = new InMemoryExecutorCatalog([['image.split', createImageSplitExecutor(processor)]]);
  const automatic = await new WorkflowRunner({ artifacts: repository, executors }).run(plan(step(
    'image.split',
    [image.id],
    { strategy: 'fixed', axis: 'vertical', maxPixels: 900 },
  )));
  assert.equal(automatic.workflow.status, 'completed');
  assert.equal(automatic.artifacts.length, 2);
  assert.deepEqual(calls.map(call => [call.operation, call.strategy]), [['split', 'fixed']]);
  assert.ok(calls[0].signal instanceof AbortSignal);

  const manual = await new WorkflowRunner({ artifacts: repository, executors }).run(plan(step(
    'image.split',
    [image.id],
    { strategy: 'manual', maxPixels: 900 },
  )));
  assert.equal(manual.workflow.status, 'waiting_manual');
  assert.equal(calls.length, 1, 'manual split must not call the automatic executor');
}

// HTML ZIP expands to separate images plus the manifest JSON report artifact.
{
  const processor: WorkflowImageProcessor = async (operation, files, options, htmlInput) => {
    assert.equal(operation, 'html');
    assert.equal(files.length, 0);
    assert.equal(htmlInput?.htmlText, '<img src="first.png"><img src="second.webp">');
    assert.equal('includeManifest' in options && options.includeManifest, true);
    return {
      success: true,
      zipBlob: await zipBlob({
        'manifest.json': '{"operation":"html","count":2}',
        'images/first.png': 'first-image',
        'images/second.webp': 'second-image',
      }),
    };
  };
  const result = await new WorkflowRunner({
    executors: new InMemoryExecutorCatalog([['html.collect', createHtmlCollectExecutor(processor)]]),
  }).run(plan(step('html.collect', [], {
    htmlText: '<img src="first.png"><img src="second.webp">',
    baseUrl: 'https://example.com/page/',
  })));
  assert.equal(result.workflow.status, 'completed');
  assert.equal(result.artifacts.filter(item => item.kind === 'file').length, 2);
  const report = result.artifacts.find(item => item.kind === 'report')!;
  assert.equal(report.mimeType, 'application/json');
  assert.deepEqual(JSON.parse(await report.blob!.text()), { operation: 'html', count: 2 });
}

const gifBytes = new TextEncoder().encode('GIF89a-deterministic');
const successFetch: VideoGifFetch = async (url, init) => {
  if (url.includes('/video-gif-progress/')) {
    return Response.json({ job: { status: 'completed', phase: 'encode', progress: 1, encodedMs: 1000 } });
  }
  assert.equal(url, '/video-gif-export');
  assert.equal(init?.method, 'POST');
  return new Response(gifBytes, {
    status: 200,
    headers: {
      'content-type': 'image/gif',
      'x-video-gif-width': '640',
      'x-video-gif-height': '360',
      'x-video-gif-frames': '15',
      'x-video-gif-duration-ms': '1000',
    },
  });
};

// Valid ranges automatically produce a signature-checked GIF artifact through the catalog runner.
{
  const video = artifact('video-input', 'clip.mp4', 'video/mp4', 'video');
  const repository = new InMemoryArtifactRepository([video]);
  let receivedLoopCount: number | undefined;
  const executor = createVideoToGifExecutor((file, options, client) => {
    receivedLoopCount = options.loopCount;
    return exportVideoGifInMemory(file, options, {
      ...client,
      fetchImpl: successFetch,
      baseUrl: '',
      jobId: 'vg_deterministic_test_job',
    });
  });
  const result = await new WorkflowRunner({
    artifacts: repository,
    executors: new InMemoryExecutorCatalog([['video.toGif', executor]]),
  }).run(plan(step('video.toGif', [video.id], { startSeconds: 0, endSeconds: 1, loop: false })));
  assert.equal(result.workflow.status, 'completed');
  assert.equal(receivedLoopCount, 1, 'loop=false must encode a single play instead of infinite looping');
  assert.equal(result.artifacts[0].mimeType, 'image/gif');
  assert.equal(result.artifacts[0].metadata.loopCount, 1);
  assert.equal(result.artifacts[0].metadata.frameCount, 15);
  assert.equal(new TextDecoder('ascii').decode(await result.artifacts[0].blob!.slice(0, 6).arrayBuffer()), 'GIF89a');

  const missingRange = await new WorkflowRunner({
    artifacts: repository,
    executors: new InMemoryExecutorCatalog([['video.toGif', executor]]),
  }).run(plan(step('video.toGif', [video.id], {})));
  assert.equal(missingRange.workflow.status, 'waiting_manual');
}

// Invalid GIF bytes are rejected, and AbortSignal cancellation reaches the fetch request.
{
  const video = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
  await assert.rejects(
    exportVideoGifInMemory(video, { startMs: 0, endMs: 1000 }, {
      signal: new AbortController().signal,
      baseUrl: '',
      jobId: 'vg_invalid_signature_job',
      fetchImpl: async url => url.includes('/video-gif-progress/')
        ? Response.json({ job: { status: 'completed', phase: 'encode', progress: 1 } })
        : new Response('not-a-gif', { status: 200 }),
    }),
    /유효한 GIF/,
  );

  const controller = new AbortController();
  const cancelFetch: VideoGifFetch = async (url, init) => {
    if (url.includes('/video-gif-progress/')) return new Response(null, { status: 404 });
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
    });
  };
  const pending = exportVideoGifInMemory(video, { startMs: 0, endMs: 1000 }, {
    signal: controller.signal,
    baseUrl: '',
    jobId: 'vg_cancel_test_job',
    fetchImpl: cancelFetch,
  });
  queueMicrotask(() => controller.abort());
  await assert.rejects(pending, (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
}

const catalog = createDefaultExecutorCatalog();
for (const capabilityId of ['image.split', 'html.collect', 'video.toGif']) {
  assert.ok(catalog.get(capabilityId), `${capabilityId} must be registered in the default executor catalog`);
}

console.log('hybridCapabilities.verify: hybrid routing, split, HTML ZIP, video success/signature/cancel, and catalog ok');
