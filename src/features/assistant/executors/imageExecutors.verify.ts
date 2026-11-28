import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { InMemoryArtifactRepository } from '../workflow/artifactRepository';
import { InMemoryExecutorCatalog } from '../workflow/executorCatalog';
import { WorkflowRunner } from '../workflow/workflowRunner';
import type {
  WorkflowArtifact,
  WorkflowPlan,
  WorkflowStep,
} from '../core/capabilityTypes';
import type { ImageProcessOptions } from '../../images/imageClient';
import type { ResizeOptions } from '../../images/types';
import {
  createImageResizeExecutor,
  createImageStitchExecutor,
  normalizeResizeParameters,
  normalizeStitchParameters,
  type WorkflowImageProcessor,
} from './imageExecutors';

function imageArtifact(id: string, name: string, contents: string): WorkflowArtifact {
  const blob = new Blob([contents], { type: 'image/png' });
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

async function zipBlob(entries: Readonly<Record<string, string>>): Promise<Blob> {
  const zip = new JSZip();
  for (const [name, contents] of Object.entries(entries)) zip.file(name, contents);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return new Blob([bytes], { type: 'application/zip' });
}

function step(
  id: string,
  capabilityId: 'image.resize' | 'image.stitch',
  options: Partial<Pick<WorkflowStep, 'dependsOn' | 'inputArtifactIds' | 'parameters'>> = {},
): WorkflowStep {
  return {
    id,
    capabilityId,
    executionMode: 'automatic',
    status: 'pending',
    dependsOn: options.dependsOn ?? [],
    inputArtifactIds: options.inputArtifactIds ?? [],
    outputArtifactIds: [],
    parameters: options.parameters ?? {},
  };
}

const first = imageArtifact('input-a', 'a.png', 'source-a');
const second = imageArtifact('input-b', 'b.png', 'source-b');
const calls: Array<{ operation: string; names: string[]; contents: string[]; options: ImageProcessOptions }> = [];
const processor: WorkflowImageProcessor = async (operation, files, options) => {
  calls.push({
    operation,
    names: files.map(file => file.name),
    contents: await Promise.all(files.map(file => file.text())),
    options,
  });
  if (operation === 'resize') {
    return {
      success: true,
      zipBlob: await zipBlob({
        'manifest.json': JSON.stringify({ operation: 'resize', count: 2 }),
        'resized/a.png': 'resized-a',
        'resized/b.webp': 'resized-b',
      }),
    };
  }
  return {
    success: true,
    zipBlob: await zipBlob({
      'manifest.json': JSON.stringify({ operation: 'stitch', count: 1 }),
      'stitched.jpg': 'stitched-output',
    }),
  };
};

const repository = new InMemoryArtifactRepository([first, second]);
const workflow: WorkflowPlan = {
  id: 'image-chain',
  version: 1,
  conversationId: 'verify',
  userIntent: '이미지 2개를 860px로 맞추고 세로로 이어 붙여줘',
  summary: 'resize then stitch',
  status: 'ready',
  steps: [
    step('resize', 'image.resize', {
      inputArtifactIds: [first.id, second.id],
      parameters: { width: 860 },
    }),
    step('stitch', 'image.stitch', {
      dependsOn: ['resize'],
      parameters: { direction: 'vertical', width: 860 },
    }),
  ],
  unsupportedRequests: [],
  createdAt: 1,
  updatedAt: 1,
};
const executors = new InMemoryExecutorCatalog([
  ['image.resize', createImageResizeExecutor(processor)],
  ['image.stitch', createImageStitchExecutor(processor)],
]);
const result = await new WorkflowRunner({ artifacts: repository, executors }).run(workflow);

assert.equal(result.workflow.status, 'completed');
assert.equal(result.workflow.steps[0].outputArtifactIds.length, 2, 'ZIP must expand into two resize artifacts');
assert.equal(result.workflow.steps[1].outputArtifactIds.length, 1);
assert.deepEqual(calls.map(call => call.operation), ['resize', 'stitch']);
assert.deepEqual(calls[1].names, ['resized/a.png', 'resized/b.webp']);
assert.deepEqual(calls[1].contents, ['resized-a', 'resized-b'], 'stitch must receive resize Blob outputs');
assert.equal(calls[0].options.outputFormat, 'png');
assert.equal(calls[0].options.quality, 92);
assert.equal((calls[0].options as ResizeOptions).preventUpscale, false);
assert.deepEqual(calls[1].options, {
  direction: 'vertical',
  matchPolicy: 'resize-to-target',
  targetWidth: 860,
  targetHeight: undefined,
  tolerancePx: 0,
  gap: 0,
  background: '#ffffff',
  outputFormat: 'png',
  quality: 92,
  groupByDimension: false,
});
const finalArtifact = repository.get(result.workflow.steps[1].outputArtifactIds[0])!;
assert.equal(finalArtifact.mimeType, 'image/jpeg');
assert.equal(finalArtifact.name, 'stitched.jpg');
assert.equal(finalArtifact.sourceStepId, 'stitch');
assert.equal(await finalArtifact.blob!.text(), 'stitched-output');
assert.notEqual(finalArtifact.mimeType, 'application/zip');

assert.deepEqual(normalizeResizeParameters({ width: -4, outputFormat: 'unknown', quality: 999 }), {
  mode: 'width',
  targetWidth: 1,
  outputFormat: 'png',
  quality: 100,
  preventUpscale: false,
});
assert.deepEqual(normalizeStitchParameters({ direction: 'horizontal', width: 720 }), {
  direction: 'horizontal',
  matchPolicy: 'resize-to-target',
  targetWidth: undefined,
  targetHeight: 720,
  tolerancePx: 0,
  gap: 0,
  background: '#ffffff',
  outputFormat: 'png',
  quality: 92,
  groupByDimension: false,
});

console.log('imageExecutors.verify: ZIP artifacts, defaults, and resize-to-stitch Blob chaining ok');
