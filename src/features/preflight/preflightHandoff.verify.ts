import assert from 'node:assert/strict';
import type { WorkflowArtifact, WorkflowStep } from '../assistant/core/capabilityTypes';
import { createPreflightResultHandoff, createPreflightWorkflowHandoff } from './preflightHandoff';

const blob = new Blob(['%PDF-handoff'], { type: 'application/pdf' });
const artifact: WorkflowArtifact = {
  id: 'source_pdf', kind: 'file', name: 'leaflet.pdf', mimeType: 'application/pdf',
  size: blob.size, blob, metadata: {}, createdAt: 1,
};
const step: WorkflowStep = {
  id: 'preflight_step', capabilityId: 'print.preflight.review', executionMode: 'hybrid',
  status: 'waiting_manual', dependsOn: [], inputArtifactIds: [artifact.id], outputArtifactIds: [],
  parameters: { aiReviewEnabled: true },
  handoff: {
    status: 'waiting', completionSignal: 'preflight.profile.confirmed',
    target: { targetTab: 'preflight', artifactIds: [artifact.id], editorState: {} },
  },
};

const handoff = createPreflightWorkflowHandoff('workflow', step, [artifact], 'request');
assert.equal(handoff?.file.name, 'leaflet.pdf');
assert.equal(handoff?.kind, 'workflow-input');
if (handoff?.kind !== 'workflow-input') throw new Error('workflow input handoff expected');
assert.equal(handoff.completionSignal, 'preflight.profile.confirmed');
assert.equal(handoff.aiReviewEnabled, true);
assert.equal(createPreflightWorkflowHandoff('workflow', { ...step, status: 'completed' }, [artifact], 'request'), null);

const reportBlob = new Blob(['{"schemaVersion":1}'], { type: 'application/json' });
const reportArtifact: WorkflowArtifact = {
  id: 'report', kind: 'report', name: 'review.json', mimeType: 'application/json',
  size: reportBlob.size, blob: reportBlob, metadata: { operation: 'print.preflight.review' }, createdAt: 2,
};
const resultHandoff = createPreflightResultHandoff(
  'workflow',
  { ...step, status: 'completed', handoff: undefined, outputArtifactIds: [reportArtifact.id] },
  [artifact],
  [reportArtifact],
  'result-request',
);
assert.equal(resultHandoff?.kind, 'completed-result');
assert.equal(resultHandoff?.file.name, 'leaflet.pdf');
if (resultHandoff?.kind !== 'completed-result') throw new Error('completed result handoff expected');
assert.equal(resultHandoff.reportArtifact, reportArtifact);

console.log('preflightHandoff.verify: workflow input and completed result contracts ok');
