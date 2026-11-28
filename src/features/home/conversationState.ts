import type {
  CapabilityId,
  UnsupportedRequest,
  WorkflowArtifact,
  WorkflowPlan,
} from '../assistant/core/capabilityTypes';
import type { WorkflowEvent } from '../assistant/workflow/workflowEvents';
import { reduceWorkflow } from '../assistant/workflow/workflowReducer';

export type ConversationAttachment = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
};

type BaseMessage = {
  id: string;
  createdAt: number;
};

export type ConversationMessage =
  | (BaseMessage & { type: 'user'; text: string; attachments: ConversationAttachment[] })
  | (BaseMessage & { type: 'assistant'; text: string; unsupportedRequests: UnsupportedRequest[] })
  | (BaseMessage & { type: 'planning'; requestId: string })
  | (BaseMessage & { type: 'clarification'; text: string })
  | (BaseMessage & { type: 'error'; text: string; suggestedCapabilityId?: CapabilityId })
  | (BaseMessage & {
      type: 'workflow';
      plan: WorkflowPlan;
      warnings: string[];
      artifacts: WorkflowArtifact[];
      runtimeAvailable?: boolean;
    });

export type ConversationState = {
  conversationId: string;
  messages: ConversationMessage[];
  activeWorkflowId: string | null;
  recoveredFromStorage: boolean;
};

export type ConversationAction =
  | { type: 'reset'; conversationId: string }
  | { type: 'hydrate'; state: ConversationState }
  | { type: 'append'; message: ConversationMessage }
  | { type: 'replace-message'; messageId: string; message: ConversationMessage }
  | { type: 'replace-planning'; requestId: string; message: ConversationMessage }
  | { type: 'replace-workflow'; workflowId: string; plan: WorkflowPlan }
  | { type: 'workflow-event'; workflowId: string; event: WorkflowEvent; now?: number }
  | { type: 'workflow-result'; workflowId: string; artifacts: readonly WorkflowArtifact[] };

export function createConversationState(conversationId: string): ConversationState {
  return { conversationId, messages: [], activeWorkflowId: null, recoveredFromStorage: false };
}

export function conversationReducer(
  state: ConversationState,
  action: ConversationAction,
): ConversationState {
  switch (action.type) {
    case 'reset':
      return createConversationState(action.conversationId);
    case 'hydrate':
      return action.state;
    case 'append':
      return {
        ...state,
        activeWorkflowId: action.message.type === 'workflow'
          ? action.message.plan.id
          : state.activeWorkflowId,
        messages: [...state.messages, action.message],
      };
    case 'replace-message':
      return {
        ...state,
        activeWorkflowId: action.message.type === 'workflow'
          ? action.message.plan.id
          : state.activeWorkflowId,
        messages: state.messages.map(message => (
          message.id === action.messageId ? action.message : message
        )),
      };
    case 'replace-planning':
      return {
        ...state,
        activeWorkflowId: action.message.type === 'workflow' ? action.message.plan.id : null,
        messages: state.messages.map(message => (
          message.type === 'planning' && message.requestId === action.requestId
            ? action.message
            : message
        )),
      };
    case 'replace-workflow':
      return {
        ...state,
        activeWorkflowId: action.workflowId,
        messages: state.messages.map(message => (
          message.type === 'workflow' && message.plan.id === action.workflowId
            ? { ...message, plan: action.plan }
            : message
        )),
      };
    case 'workflow-event':
      return {
        ...state,
        messages: state.messages.map(message => (
          message.type === 'workflow' && message.plan.id === action.workflowId
            ? { ...message, plan: reduceWorkflow(message.plan, action.event, action.now) }
            : message
        )),
      };
    case 'workflow-result':
      return {
        ...state,
        messages: state.messages.map(message => (
          message.type === 'workflow' && message.plan.id === action.workflowId
            ? { ...message, artifacts: [...action.artifacts] }
            : message
        )),
      };
  }
}

export function activeWorkflowMessage(state: ConversationState) {
  return [...state.messages].reverse().find(message => (
    message.type === 'workflow' && message.plan.id === state.activeWorkflowId
  ));
}
