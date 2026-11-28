import assert from 'node:assert/strict';
import type { WorkflowArtifact, WorkflowStep } from '../assistant/core/capabilityTypes';
import { createImageWorkflowHandoff } from './workHandoff';

const blob = new Blob(['image'], { type: 'image/png' });
const artifact: WorkflowArtifact = {
  id: 'prepared-image',
  kind: 'file',
  name: 'prepared.png',
  mimeType: 'image/png',
  size: blob.size,
  blob,
  metadata: { lastModified: 1234 },
  createdAt: 1,
};
const step: WorkflowStep = {
  id: 'manual-split',
  capabilityId: 'image.split',
  executionMode: 'hybrid',
  status: 'waiting_manual',
  dependsOn: [],
  inputArtifactIds: [],
  outputArtifactIds: [],
  parameters: { strategy: 'manual', axis: 'horizontal', maxPixels: 1400, outputFormat: 'webp' },
  handoff: {
    status: 'waiting',
    completionSignal: 'image.split.selection.completed',
    target: {
      targetTab: 'images',
      targetMode: 'split',
      artifactIds: [artifact.id],
      editorState: { strategy: 'manual', axis: 'horizontal', maxPixels: 1400, outputFormat: 'webp' },
    },
  },
};

const handoff = createImageWorkflowHandoff('workflow-1', step, [artifact], 'request-1');
assert.ok(handoff);
assert.equal(handoff.workflowId, 'workflow-1');
assert.equal(handoff.stepId, 'manual-split');
assert.equal(handoff.completionSignal, 'image.split.selection.completed');
assert.deepEqual(handoff.settings, {
  maxPixels: 1400,
  axis: 'horizontal',
  strategy: 'manual',
  outputFormat: 'webp',
});
assert.equal(handoff.files.length, 1);
assert.ok(handoff.files[0] instanceof File);
assert.equal(handoff.files[0].name, artifact.name);
assert.equal(handoff.files[0].type, artifact.mimeType);
assert.equal(handoff.files[0].lastModified, 1234);
assert.equal(await handoff.files[0].text(), 'image');

const htmlStep: WorkflowStep = {
  ...step,
  id: 'manual-html',
  capabilityId: 'html.collect',
  parameters: {},
  handoff: {
    status: 'waiting',
    completionSignal: 'html.collect.source.confirmed',
    target: {
      targetTab: 'images',
      targetMode: 'html',
      artifactIds: [],
      editorState: { baseUrl: 'https://example.com/', createCombinedImage: true, outputFormat: 'png' },
    },
  },
};
const htmlHandoff = createImageWorkflowHandoff('workflow-2', htmlStep, [], 'request-2');
assert.ok(htmlHandoff);
assert.equal(htmlHandoff.mode, 'html');
assert.equal(htmlHandoff.files.length, 0);
assert.equal(htmlHandoff.settings.baseUrl, 'https://example.com/');
assert.equal(htmlHandoff.settings.createCombinedImage, true);

console.log('workHandoff.verify: image split and HTML manual workflow handoffs ok');
