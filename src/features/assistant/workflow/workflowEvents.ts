import type {
  HandoffState,
  StepProgress,
  WorkflowError,
} from '../core/capabilityTypes';

export type WorkflowEvent =
  | { type: 'job.created'; workflowId: string }
  | { type: 'job.started'; workflowId: string }
  | { type: 'step.started'; stepId: string; label: string }
  | { type: 'step.progress'; stepId: string; progress: StepProgress }
  | { type: 'step.completed'; stepId: string; artifactIds: string[] }
  | { type: 'step.waiting_manual'; stepId: string; handoff: HandoffState }
  | { type: 'step.skipped'; stepId: string; reason: string }
  | { type: 'step.failed'; stepId: string; error: WorkflowError }
  | { type: 'job.completed'; workflowId: string; artifactIds: string[] }
  | { type: 'job.partial'; workflowId: string; artifactIds: string[] }
  | { type: 'job.failed'; workflowId: string; error: WorkflowError }
  | { type: 'job.cancelled'; workflowId: string };

export type WorkflowEventListener = (event: WorkflowEvent) => void;

export class WorkflowEventEmitter {
  private readonly listeners = new Set<WorkflowEventListener>();

  subscribe(listener: WorkflowEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: WorkflowEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
