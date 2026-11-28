import assert from 'node:assert/strict';
import type { WorkflowArtifact, WorkflowStep } from '../assistant/core/capabilityTypes';
import {
  createGifWorkflowHandoff,
  createViewerWorkflowHandoff,
  hasGifWorkflowCompletionContext,
  normalizeGifWorkSettings,
} from './gifWorkHandoff';

const now = Date.now();
const videoArtifact: WorkflowArtifact = {
  id: 'video', kind: 'file', name: 'clip.mp4', mimeType: 'video/mp4', size: 3,
  blob: new Blob(['mp4'], { type: 'video/mp4' }), metadata: { lastModified: 123 }, createdAt: now,
};

function waitingStep(capabilityId: 'gif.create' | 'video.toGif' | 'file.inspect', editorState: WorkflowStep['parameters']): WorkflowStep {
  return {
    id: 'step', capabilityId, executionMode: capabilityId === 'file.inspect' ? 'manual' : 'hybrid',
    status: 'waiting_manual', dependsOn: [], inputArtifactIds: ['video'], outputArtifactIds: [], parameters: {},
    handoff: {
      status: 'waiting', completionSignal: 'manual',
      target: { targetTab: capabilityId === 'file.inspect' ? 'illustrator' : 'gif', artifactIds: ['video'], editorState },
    },
  };
}

assert.deepEqual(normalizeGifWorkSettings('design', {
  width: 4096, fps: 12.4, loop: false, presetId: 'light-sweep', effectId: 'count-up',
  targetLayer: `  ${'A'.repeat(140)}  `, durationMs: 9000, countFrom: -2, countTo: 19900,
  prefix: '$', suffix: '원', startSeconds: 1.25,
}), {
  width: 860, fps: 12, loopCount: 1, presetId: 'light-sweep', effectId: 'count-up',
  targetLayer: 'A'.repeat(128), durationMs: 4000, countFrom: -2, countTo: 19900,
  prefix: '$', suffix: '원', startMs: 1250, endMs: undefined,
});

const handoff = createGifWorkflowHandoff(
  'workflow', waitingStep('video.toGif', { startSeconds: 2, width: 1200, loop: true }),
  [videoArtifact], 'request',
);
assert.equal(handoff?.mode, 'video');
assert.equal(handoff?.files[0]?.name, 'clip.mp4');
assert.equal(handoff?.files[0]?.lastModified, 123);
assert.equal(handoff?.settings.startMs, 2000);
assert.equal(handoff?.settings.loopCount, 0);
assert.equal(hasGifWorkflowCompletionContext(handoff), true);
assert.equal(hasGifWorkflowCompletionContext(handoff ? { ...handoff, workflowId: undefined, stepId: undefined, completionSignal: undefined } : null), false);

const viewer = createViewerWorkflowHandoff('workflow', waitingStep('file.inspect', {}), [videoArtifact], 'viewer');
assert.equal(viewer?.file.name, 'clip.mp4');
assert.equal(viewer?.completionSignal, 'manual');
assert.equal(createGifWorkflowHandoff('workflow', waitingStep('gif.create', {}), [], 'empty'), null);

console.log('gifWorkHandoff.verify: Blob conversion, mode inference and safe settings normalization ok');
