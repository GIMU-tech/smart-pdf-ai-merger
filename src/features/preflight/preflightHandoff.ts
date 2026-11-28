import type { WorkflowArtifact, WorkflowStep } from '../assistant/core/capabilityTypes';

type PreflightWorkflowInputHandoff = {
  kind: 'workflow-input';
  requestId: string;
  workflowId: string;
  stepId: string;
  completionSignal: string;
  file: File;
  profileJson?: string;
  aiReviewEnabled?: boolean;
};

type PreflightCompletedResultHandoff = {
  kind: 'completed-result';
  requestId: string;
  workflowId: string;
  stepId: string;
  file: File;
  reportArtifact: WorkflowArtifact;
};

export type PreflightWorkHandoff = PreflightWorkflowInputHandoff | PreflightCompletedResultHandoff;

function fileFromArtifact(artifact: WorkflowArtifact): File | null {
  if (!artifact.blob) return null;
  return new File([artifact.blob], artifact.name, {
    type: artifact.mimeType || 'application/pdf',
    lastModified: artifact.createdAt,
  });
}

export function createPreflightWorkflowHandoff(
  workflowId: string,
  step: WorkflowStep,
  artifacts: readonly WorkflowArtifact[],
  requestId: string,
): PreflightWorkHandoff | null {
  if (step.capabilityId !== 'print.preflight.review'
    || step.status !== 'waiting_manual'
    || step.handoff?.status !== 'waiting') return null;
  const artifact = artifacts[0];
  const file = artifact ? fileFromArtifact(artifact) : null;
  if (!file) return null;
  return {
    kind: 'workflow-input',
    requestId,
    workflowId,
    stepId: step.id,
    completionSignal: step.handoff.completionSignal,
    file,
    profileJson: typeof step.parameters.profileJson === 'string' ? step.parameters.profileJson : undefined,
    aiReviewEnabled: step.parameters.aiReviewEnabled === true,
  };
}

export function createPreflightResultHandoff(
  workflowId: string,
  step: WorkflowStep,
  inputArtifacts: readonly WorkflowArtifact[],
  outputArtifacts: readonly WorkflowArtifact[],
  requestId: string,
): PreflightWorkHandoff | null {
  if (step.capabilityId !== 'print.preflight.review' || step.status !== 'completed') return null;
  const source = inputArtifacts.find(artifact => (
    artifact.blob
    && (artifact.mimeType === 'application/pdf' || /\.(?:pdf|ai)$/i.test(artifact.name))
  ));
  const reportArtifact = outputArtifacts.find(artifact => (
    artifact.kind === 'report'
    && artifact.mimeType === 'application/json'
    && artifact.blob
  ));
  const file = source ? fileFromArtifact(source) : null;
  if (!file || !reportArtifact) return null;
  return {
    kind: 'completed-result',
    requestId,
    workflowId,
    stepId: step.id,
    file,
    reportArtifact,
  };
}
