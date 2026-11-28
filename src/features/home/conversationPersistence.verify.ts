import assert from 'node:assert/strict';
import type { WorkflowArtifact, WorkflowPlan, WorkflowStep } from '../assistant/core/capabilityTypes';
import { createConversationState, type ConversationState } from './conversationState';
import {
  CONVERSATION_MAX_AGE_MS,
  CONVERSATION_STORAGE_BUDGET_BYTES,
  CONVERSATION_STORAGE_KEY,
  loadConversationHistory,
  prepareWorkflowRetry,
  restoreConversation,
  saveConversation,
  serializeConversation,
  type ConversationStorageAdapter,
} from './conversationPersistence';

class MemoryStorage implements ConversationStorageAdapter {
  readonly values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

const now = 1_800_000_000_000;
const baseStep: WorkflowStep = {
  id: 'step-1',
  capabilityId: 'pdf.merge',
  executionMode: 'automatic',
  status: 'running',
  dependsOn: [],
  inputArtifactIds: ['input-1'],
  outputArtifactIds: [],
  parameters: {},
};
const workflow: WorkflowPlan = {
  id: 'workflow-1',
  version: 1,
  conversationId: 'conversation-1',
  userIntent: 'PDF 병합',
  summary: 'PDF 병합',
  status: 'running',
  steps: [
    { ...baseStep, id: 'done', status: 'completed', outputArtifactIds: ['output-1'] },
    {
      ...baseStep,
      id: 'running',
      dependsOn: ['done'],
      parameters: { apiKey: 'unprefixed-secret', note: 'Bearer abcdefghijklmnop' },
    },
  ],
  unsupportedRequests: [],
  createdAt: now - 10,
  updatedAt: now - 5,
};
const artifact: WorkflowArtifact = {
  id: 'output-1',
  kind: 'file',
  name: 'merged.pdf',
  mimeType: 'application/pdf',
  size: 123,
  blob: new Blob(['private file contents']),
  objectUrl: 'blob:private',
  localPath: 'C:\\private\\merged.pdf',
  sourceStepId: 'done',
  metadata: {
    pages: 3,
    apiKey: 'nvapi-secret-value',
    localPath: 'C:\\private\\merged.pdf',
    preset: 'print',
  },
  createdAt: now,
};
const state: ConversationState = {
  ...createConversationState('conversation-1'),
  activeWorkflowId: workflow.id,
  messages: [
    {
      id: 'user-1',
      type: 'user',
      text: '병합해줘 apiKey=nvapi-secret-value',
      attachments: [{ id: 'file-1', name: 'one.pdf', size: 50, mimeType: 'application/pdf' }],
      createdAt: now,
    },
    {
      id: 'workflow-message-1',
      type: 'workflow',
      plan: workflow,
      warnings: [],
      artifacts: [artifact],
      runtimeAvailable: true,
      createdAt: now,
    },
    { id: 'planning-1', type: 'planning', requestId: 'request-1', createdAt: now },
  ],
};

const serialized = serializeConversation(state, now);
const serializedText = JSON.stringify(serialized);
assert.equal(serializedText.includes('private file contents'), false);
assert.equal(serializedText.includes('blob:private'), false);
assert.equal(serializedText.includes('C:\\\\private'), false);
assert.equal(serializedText.includes('nvapi-secret-value'), false);
assert.equal(serializedText.includes('unprefixed-secret'), false);
assert.equal(serializedText.includes('abcdefghijklmnop'), false);
const serializedWorkflow = serialized.state.messages.find(message => message.type === 'workflow');
assert.equal(serializedWorkflow?.type, 'workflow');
if (serializedWorkflow?.type !== 'workflow') throw new Error('workflow expected');
assert.equal(serializedWorkflow.artifacts[0].name, 'merged.pdf');
assert.equal(serializedWorkflow.artifacts[0].mimeType, 'application/pdf');
assert.equal(serializedWorkflow.artifacts[0].size, 123);
assert.equal(serializedWorkflow.artifacts[0].metadata.preset, 'print');
assert.equal('apiKey' in serializedWorkflow.artifacts[0].metadata, false);
assert.equal('blob' in serializedWorkflow.artifacts[0], false);
assert.equal('objectUrl' in serializedWorkflow.artifacts[0], false);
assert.equal('localPath' in serializedWorkflow.artifacts[0], false);

const restored = restoreConversation(serialized, now + 1);
assert.equal(restored.recoveredFromStorage, true);
const restoredWorkflow = restored.messages.find(message => message.type === 'workflow');
assert.equal(restoredWorkflow?.type, 'workflow');
if (restoredWorkflow?.type !== 'workflow') throw new Error('workflow expected');
assert.equal(restoredWorkflow.runtimeAvailable, false);
assert.equal(restoredWorkflow.plan.status, 'partial');
assert.equal(restoredWorkflow.plan.steps[0].status, 'completed');
assert.equal(restoredWorkflow.plan.steps[1].status, 'failed');
assert.equal(restoredWorkflow.plan.steps[1].error?.code, 'workflow.interrupted');
assert.equal(restoredWorkflow.plan.steps[1].error?.retryable, true);
assert.equal(restored.messages.at(-1)?.type, 'error');

const waitingPlan: WorkflowPlan = {
  ...workflow,
  status: 'waiting_manual',
  steps: [
    { ...baseStep, id: 'done', status: 'completed', outputArtifactIds: ['output-1'] },
    {
      ...baseStep,
      id: 'manual',
      capabilityId: 'image.split',
      executionMode: 'hybrid',
      status: 'waiting_manual',
      dependsOn: ['done'],
      handoff: {
        status: 'waiting',
        completionSignal: 'image.split.completed',
        target: {
          targetTab: 'images',
          targetMode: 'split',
          artifactIds: ['output-1'],
          editorState: { mode: 'manual' },
        },
      },
    },
    { ...baseStep, id: 'remaining', status: 'pending', dependsOn: ['manual'] },
  ],
};
const waitingStored = serializeConversation({
  ...createConversationState('waiting-conversation'),
  activeWorkflowId: waitingPlan.id,
  messages: [{
    id: 'waiting-message',
    type: 'workflow',
    plan: waitingPlan,
    warnings: [],
    artifacts: [artifact],
    runtimeAvailable: true,
    createdAt: now,
  }],
}, now);
const waitingRestored = restoreConversation(waitingStored, now + 1);
const waitingMessage = waitingRestored.messages[0];
assert.equal(waitingMessage.type, 'workflow');
if (waitingMessage.type !== 'workflow') throw new Error('workflow expected');
assert.equal(waitingMessage.plan.status, 'waiting_manual');
assert.equal(waitingMessage.plan.steps[1].handoff?.target.targetMode, 'split');
assert.deepEqual(waitingMessage.plan.steps.map(step => step.status), ['completed', 'waiting_manual', 'pending']);

const retrySteps: WorkflowStep[] = [
  { ...baseStep, id: 'completed', status: 'completed', outputArtifactIds: ['kept'] },
  { ...baseStep, id: 'failed', status: 'failed', error: { code: 'x', message: 'x', retryable: true } },
  { ...baseStep, id: 'cancelled', status: 'cancelled' },
  { ...baseStep, id: 'skipped', status: 'skipped' },
  { ...baseStep, id: 'waiting', status: 'waiting_manual' },
];
const retried = prepareWorkflowRetry({ ...workflow, status: 'partial', steps: retrySteps }, now + 2);
assert.equal(retried.status, 'ready');
assert.deepEqual(retried.steps.map(step => step.status), [
  'completed', 'pending', 'pending', 'pending', 'waiting_manual',
]);
assert.deepEqual(retried.steps[0].outputArtifactIds, ['kept']);

const storage = new MemoryStorage();
for (let index = 0; index < 25; index += 1) {
  saveConversation(storage, {
    ...createConversationState(`conversation-${index}`),
    messages: [{
      id: `user-${index}`,
      type: 'user',
      text: `작업 ${index}`,
      attachments: [],
      createdAt: now + index,
    }],
  }, now + index);
}
assert.equal(loadConversationHistory(storage, now + 30).length, 20);
assert.ok(new TextEncoder().encode(storage.getItem(CONVERSATION_STORAGE_KEY) ?? '').byteLength <= CONVERSATION_STORAGE_BUDGET_BYTES);

const sizeStorage = new MemoryStorage();
for (let index = 0; index < 8; index += 1) {
  saveConversation(sizeStorage, {
    ...createConversationState(`large-${index}`),
    messages: [{
      id: `large-user-${index}`,
      type: 'user',
      text: `${index}-${'가'.repeat(350_000)}`,
      attachments: [],
      createdAt: now + index,
    }],
  }, now + index);
}
assert.ok(loadConversationHistory(sizeStorage, now + 10).length < 8);
assert.ok(new TextEncoder().encode(sizeStorage.getItem(CONVERSATION_STORAGE_KEY) ?? '').byteLength <= CONVERSATION_STORAGE_BUDGET_BYTES);

const envelope = JSON.parse(storage.getItem(CONVERSATION_STORAGE_KEY) ?? '{}') as { conversations: typeof serialized[] };
envelope.conversations.push({ ...serialized, conversationId: 'expired', savedAt: now - CONVERSATION_MAX_AGE_MS - 1 });
storage.setItem(CONVERSATION_STORAGE_KEY, JSON.stringify(envelope));
assert.equal(loadConversationHistory(storage, now).some(item => item.conversationId === 'expired'), false);

const failingStorage: ConversationStorageAdapter = {
  getItem: () => null,
  setItem: () => { throw new Error('quota'); },
};
assert.doesNotThrow(() => saveConversation(failingStorage, state, now));

console.log('conversationPersistence.verify: safe metadata, recovery, retry reset, expiry, limits, and storage failure ok');
