import type { WorkflowPlan, WorkflowStep } from '../core/capabilityTypes';
import type { WorkflowEvent } from './workflowEvents';

function updateStep(
  workflow: WorkflowPlan,
  stepId: string,
  update: (step: WorkflowStep) => WorkflowStep,
  now: number,
): WorkflowPlan {
  return {
    ...workflow,
    steps: workflow.steps.map(step => step.id === stepId ? update(step) : step),
    updatedAt: now,
  };
}

export function reduceWorkflow(
  workflow: WorkflowPlan,
  event: WorkflowEvent,
  now = Date.now(),
): WorkflowPlan {
  switch (event.type) {
    case 'job.created':
      return { ...workflow, status: 'ready', updatedAt: now };
    case 'job.started':
      return { ...workflow, status: 'running', updatedAt: now };
    case 'step.started':
      return updateStep(workflow, event.stepId, step => ({
        ...step, status: 'running', error: undefined, progress: undefined,
      }), now);
    case 'step.progress':
      return updateStep(workflow, event.stepId, step => ({ ...step, progress: event.progress }), now);
    case 'step.completed':
      return updateStep(workflow, event.stepId, step => ({
        ...step,
        status: 'completed',
        outputArtifactIds: [...event.artifactIds],
        error: undefined,
        handoff: step.handoff
          ? { ...step.handoff, status: 'completed', completedAt: now }
          : undefined,
      }), now);
    case 'step.waiting_manual':
      return {
        ...updateStep(workflow, event.stepId, step => ({
          ...step, status: 'waiting_manual', handoff: event.handoff,
        }), now),
        status: 'waiting_manual',
      };
    case 'step.skipped':
      return updateStep(workflow, event.stepId, step => ({
        ...step,
        status: 'skipped',
        error: { code: 'dependency.failed', message: event.reason, retryable: false },
      }), now);
    case 'step.failed':
      return updateStep(workflow, event.stepId, step => ({ ...step, status: 'failed', error: event.error }), now);
    case 'job.completed':
      return { ...workflow, status: 'completed', updatedAt: now };
    case 'job.partial':
      return { ...workflow, status: 'partial', updatedAt: now };
    case 'job.failed':
      return { ...workflow, status: 'failed', updatedAt: now };
    case 'job.cancelled':
      return {
        ...workflow,
        status: 'cancelled',
        steps: workflow.steps.map(step => (
          step.status === 'pending' || step.status === 'running'
            ? { ...step, status: 'cancelled' as const }
            : step
        )),
        updatedAt: now,
      };
  }
}
