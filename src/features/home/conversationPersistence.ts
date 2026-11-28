import type {
  ArtifactMetadataValue,
  ScalarValue,
  WorkflowArtifact,
  WorkflowPlan,
} from '../assistant/core/capabilityTypes';
import type {
  ConversationMessage,
  ConversationState,
} from './conversationState';

export const CONVERSATION_STORAGE_KEY = 'gani-flow.conversations.v1';
export const CONVERSATION_HISTORY_LIMIT = 20;
export const CONVERSATION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const CONVERSATION_STORAGE_BUDGET_BYTES = 2 * 1024 * 1024;

export type ConversationStorageAdapter = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export type StoredConversation = {
  version: 1;
  conversationId: string;
  title: string;
  savedAt: number;
  state: Omit<ConversationState, 'recoveredFromStorage'>;
};

type StoredConversationEnvelope = {
  version: 1;
  conversations: StoredConversation[];
};

const SENSITIVE_KEY = /(api[-_ ]?key|authorization|bearer|password|secret|token|blob|object[-_ ]?url|local[-_ ]?path|content|html|data[-_ ]?url|base64|bytes|binary)/i;

function utf8Size(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/\b(?:sk|nvapi)-[A-Za-z0-9_-]{12,}\b/g, '[민감정보 저장 안 함]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, '[민감정보 저장 안 함]')
    .replace(
      /\b((?:[A-Z0-9]+[-_ ])?api[-_ ]?key|password|secret|token)\s*[:=]\s*[^\s,;]+/gi,
      (_match, label: string) => `${label}=[저장 안 함]`,
    );
}

function sanitizeMetadata(
  metadata: Record<string, ArtifactMetadataValue>,
): Record<string, ArtifactMetadataValue> {
  const sanitized: Record<string, ArtifactMetadataValue> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (typeof value === 'string') {
      sanitized[key] = redactSensitiveText(value);
      continue;
    }
    if (Array.isArray(value)) {
      sanitized[key] = value.map(item => (
        typeof item === 'string' ? redactSensitiveText(item) : item
      )) as readonly (string | number | boolean | null)[];
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

function sanitizeParameters(parameters: Record<string, ScalarValue>): Record<string, ScalarValue> {
  const sanitized: Record<string, ScalarValue> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (SENSITIVE_KEY.test(key)) continue;
    sanitized[key] = typeof value === 'string' ? redactSensitiveText(value) : value;
  }
  return sanitized;
}

export function serializeArtifactMetadata(artifact: WorkflowArtifact): WorkflowArtifact {
  return {
    id: artifact.id,
    kind: artifact.kind,
    name: redactSensitiveText(artifact.name),
    mimeType: artifact.mimeType,
    size: artifact.size,
    sourceStepId: artifact.sourceStepId,
    metadata: sanitizeMetadata(artifact.metadata),
    createdAt: artifact.createdAt,
  };
}

function normalizeInterruptedWorkflow(workflow: WorkflowPlan, now: number): WorkflowPlan {
  if (workflow.status !== 'running' && workflow.status !== 'planning') return workflow;
  const completedCount = workflow.steps.filter(step => step.status === 'completed').length;
  const interruptedStepId = workflow.steps.find(step => step.status === 'running')?.id
    ?? workflow.steps.find(step => step.status === 'pending')?.id;
  return {
    ...workflow,
    status: completedCount > 0 ? 'partial' : 'failed',
    updatedAt: now,
    steps: workflow.steps.map(step => step.id === interruptedStepId
      ? {
          ...step,
          status: 'failed' as const,
          progress: undefined,
          error: {
            code: 'workflow.interrupted',
            message: '새로고침으로 실행이 중단되었습니다.',
            retryable: true,
          },
        }
      : step),
  };
}

function sanitizeWorkflow(workflow: WorkflowPlan): WorkflowPlan {
  return {
    ...workflow,
    userIntent: redactSensitiveText(workflow.userIntent),
    summary: redactSensitiveText(workflow.summary),
    unsupportedRequests: workflow.unsupportedRequests.map(request => ({
      ...request,
      description: redactSensitiveText(request.description),
      reason: redactSensitiveText(request.reason),
    })),
    steps: workflow.steps.map(step => ({
      ...step,
      parameters: sanitizeParameters(step.parameters),
      progress: step.progress
        ? {
            ...step.progress,
            message: step.progress.message
              ? redactSensitiveText(step.progress.message)
              : undefined,
          }
        : undefined,
      error: step.error
        ? { ...step.error, message: redactSensitiveText(step.error.message) }
        : undefined,
      handoff: step.handoff
        ? {
            ...step.handoff,
            target: {
              ...step.handoff.target,
              editorState: sanitizeMetadata(step.handoff.target.editorState),
            },
          }
        : undefined,
    })),
  };
}

function serializeMessage(message: ConversationMessage): ConversationMessage {
  if (message.type === 'user') {
    return {
      ...message,
      text: redactSensitiveText(message.text),
      attachments: message.attachments.map(attachment => ({ ...attachment })),
    };
  }
  if (message.type === 'assistant') {
    return {
      ...message,
      text: redactSensitiveText(message.text),
      unsupportedRequests: message.unsupportedRequests.map(request => ({
        ...request,
        description: redactSensitiveText(request.description),
        reason: redactSensitiveText(request.reason),
      })),
    };
  }
  if (message.type === 'clarification' || message.type === 'error') {
    return { ...message, text: redactSensitiveText(message.text) };
  }
  if (message.type === 'workflow') {
    return {
      ...message,
      runtimeAvailable: false,
      plan: sanitizeWorkflow(message.plan),
      warnings: message.warnings.map(redactSensitiveText),
      artifacts: message.artifacts.map(serializeArtifactMetadata),
    };
  }
  return { ...message };
}

function conversationTitle(messages: readonly ConversationMessage[]): string {
  const userMessage = messages.find(message => message.type === 'user');
  if (!userMessage || userMessage.type !== 'user') return '새 대화';
  const title = redactSensitiveText(userMessage.text).trim().replace(/\s+/g, ' ');
  return title.slice(0, 60) || userMessage.attachments[0]?.name || '파일 작업';
}

export function serializeConversation(
  state: ConversationState,
  now = Date.now(),
): StoredConversation {
  return {
    version: 1,
    conversationId: state.conversationId,
    title: conversationTitle(state.messages),
    savedAt: now,
    state: {
      conversationId: state.conversationId,
      activeWorkflowId: state.activeWorkflowId,
      messages: state.messages.map(serializeMessage),
    },
  };
}

export function restoreConversation(
  stored: StoredConversation,
  now = Date.now(),
): ConversationState {
  return {
    ...stored.state,
    recoveredFromStorage: true,
    messages: stored.state.messages.map(message => {
      if (message.type === 'planning') {
        return {
          id: message.id,
          type: 'error' as const,
          text: '새로고침으로 계획 요청이 중단되었습니다. 원본 파일을 다시 첨부해 새 요청을 보내주세요.',
          createdAt: message.createdAt,
        };
      }
      if (message.type === 'workflow') {
        return {
          ...message,
          runtimeAvailable: false,
          plan: normalizeInterruptedWorkflow(message.plan, now),
        };
      }
      return message;
    }),
  };
}

function parseEnvelope(value: string | null): StoredConversationEnvelope {
  if (!value) return { version: 1, conversations: [] };
  const parsed = JSON.parse(value) as Partial<StoredConversationEnvelope>;
  if (parsed.version !== 1 || !Array.isArray(parsed.conversations)) {
    return { version: 1, conversations: [] };
  }
  return { version: 1, conversations: parsed.conversations as StoredConversation[] };
}

function withinPolicy(
  conversations: readonly StoredConversation[],
  now: number,
): StoredConversation[] {
  const fresh = conversations
    .filter(item => item.version === 1 && now - item.savedAt <= CONVERSATION_MAX_AGE_MS)
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, CONVERSATION_HISTORY_LIMIT);
  const kept: StoredConversation[] = [];
  for (const item of fresh) {
    const candidate = JSON.stringify({ version: 1, conversations: [...kept, item] });
    if (utf8Size(candidate) > CONVERSATION_STORAGE_BUDGET_BYTES) continue;
    kept.push(item);
  }
  return kept;
}

export function loadConversationHistory(
  storage: ConversationStorageAdapter | null,
  now = Date.now(),
): StoredConversation[] {
  if (!storage) return [];
  try {
    return withinPolicy(parseEnvelope(storage.getItem(CONVERSATION_STORAGE_KEY)).conversations, now);
  } catch {
    return [];
  }
}

export function saveConversation(
  storage: ConversationStorageAdapter | null,
  state: ConversationState,
  now = Date.now(),
): StoredConversation[] {
  if (!storage || state.messages.length === 0) return loadConversationHistory(storage, now);
  const existing = loadConversationHistory(storage, now)
    .filter(item => item.conversationId !== state.conversationId);
  const conversations = withinPolicy([serializeConversation(state, now), ...existing], now);
  try {
    storage.setItem(CONVERSATION_STORAGE_KEY, JSON.stringify({ version: 1, conversations }));
  } catch {
    // History persistence is best effort and must never block manual or AI tools.
  }
  return conversations;
}

export function prepareWorkflowRetry(workflow: WorkflowPlan, now = Date.now()): WorkflowPlan {
  return {
    ...workflow,
    status: 'ready',
    updatedAt: now,
    steps: workflow.steps.map(step => (
      step.status === 'failed' || step.status === 'cancelled' || step.status === 'skipped'
        ? {
            ...step,
            status: 'pending' as const,
            progress: undefined,
            error: undefined,
            handoff: undefined,
          }
        : step
    )),
  };
}
