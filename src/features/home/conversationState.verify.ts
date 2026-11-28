import assert from 'node:assert/strict';
import type { WorkflowPlan } from '../assistant/core/capabilityTypes';
import { conversationReducer, createConversationState } from './conversationState';

const workflow: WorkflowPlan = {
  id: 'workflow-1',
  version: 1,
  conversationId: 'conversation-1',
  userIntent: 'PDF 병합',
  summary: 'PDF 두 개 병합',
  status: 'ready',
  steps: [{
    id: 'step-1',
    capabilityId: 'pdf.merge',
    executionMode: 'automatic',
    status: 'pending',
    dependsOn: [],
    inputArtifactIds: [],
    outputArtifactIds: [],
    parameters: {},
  }],
  unsupportedRequests: [],
  createdAt: 1,
  updatedAt: 1,
};

let state = createConversationState('conversation-1');
state = conversationReducer(state, {
  type: 'append',
  message: { id: 'planning-1', type: 'planning', requestId: 'request-1', createdAt: 1 },
});
state = conversationReducer(state, {
  type: 'replace-message',
  messageId: 'planning-1',
  message: { id: 'planning-1', type: 'planning', requestId: 'request-2', createdAt: 2 },
});
assert.equal(state.messages[0].type === 'planning' ? state.messages[0].requestId : '', 'request-2');
state = conversationReducer(state, {
  type: 'replace-planning',
  requestId: 'request-2',
  message: { id: 'workflow-message-1', type: 'workflow', plan: workflow, warnings: [], artifacts: [], createdAt: 3 },
});
state = conversationReducer(state, {
  type: 'workflow-event',
  workflowId: workflow.id,
  event: { type: 'step.started', stepId: 'step-1', label: 'PDF 병합 처리 중' },
  now: 4,
});

const running = state.messages[0];
assert.equal(running.type, 'workflow');
if (running.type !== 'workflow') throw new Error('workflow message expected');
assert.equal(running.plan.steps[0].status, 'running');

state = conversationReducer(state, {
  type: 'workflow-event',
  workflowId: workflow.id,
  event: { type: 'step.completed', stepId: 'step-1', artifactIds: ['artifact-1'] },
  now: 5,
});
const completed = state.messages[0];
assert.equal(completed.type, 'workflow');
if (completed.type !== 'workflow') throw new Error('workflow message expected');
assert.equal(completed.plan.steps[0].status, 'completed');
assert.deepEqual(completed.plan.steps[0].outputArtifactIds, ['artifact-1']);

console.log('conversationState.verify: planning replacement and workflow event updates ok');
