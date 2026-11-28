import {
  artifactMatchesCapabilityInput,
  getCapability,
  validateCapabilityChain,
  validateCapabilityRequest,
} from '../capabilities/capabilityRegistry';
import type {
  ArtifactRepository,
  CapabilityDescriptor,
  HandoffState,
  WorkflowArtifact,
  WorkflowCheckpoint,
  WorkflowError,
  WorkflowPlan,
  WorkflowStep,
} from '../core/capabilityTypes';
import { InMemoryArtifactRepository } from './artifactRepository';
import {
  DependencyResolutionError,
  resolveDependencyOrder,
  resolveStepInputArtifacts,
} from './dependencyResolver';
import {
  createDefaultExecutorCatalog,
  type ExecutorCatalog,
} from './executorCatalog';
import {
  WorkflowEventEmitter,
  type WorkflowEvent,
  type WorkflowEventListener,
} from './workflowEvents';
import { reduceWorkflow } from './workflowReducer';

export type WorkflowRunResult = {
  workflow: WorkflowPlan;
  artifacts: readonly WorkflowArtifact[];
  checkpoint?: WorkflowCheckpoint;
};

export type WorkflowRunnerOptions = {
  artifacts?: ArtifactRepository;
  executors?: ExecutorCatalog;
  environment?: 'web' | 'electron';
  onEvent?: WorkflowEventListener;
  now?: () => number;
};

export type WorkflowResumeInput = {
  workflow: WorkflowPlan;
  checkpoint: WorkflowCheckpoint;
  manualArtifacts: readonly WorkflowArtifact[];
};

function workflowError(code: string, message: string, retryable = false): WorkflowError {
  return { code, message, retryable };
}

function errorFrom(error: unknown): WorkflowError {
  if (error instanceof DependencyResolutionError) return workflowError(error.code, error.message);
  if (error instanceof Error) return workflowError('executor.failed', error.message, true);
  return workflowError('executor.failed', String(error), true);
}

function outputArtifactsIssue(
  descriptor: CapabilityDescriptor,
  artifacts: readonly WorkflowArtifact[],
): string | null {
  if (artifacts.length === 0) {
    return descriptor.outputTypes.length === 0
      ? null
      : `${descriptor.id} 단계 결과 artifact가 없습니다.`;
  }
  const invalid = artifacts.find(artifact => !descriptor.outputTypes.includes(artifact.kind));
  return invalid
    ? `${descriptor.id} 단계가 허용되지 않은 ${invalid.kind} artifact를 반환했습니다.`
    : null;
}

function allArtifactIds(workflow: WorkflowPlan): string[] {
  return workflow.steps.flatMap(step => step.outputArtifactIds);
}

function listArtifacts(repository: ArtifactRepository, artifactIds: readonly string[]): WorkflowArtifact[] {
  return artifactIds.flatMap(artifactId => {
    const artifact = repository.get(artifactId);
    return artifact ? [artifact] : [];
  });
}

function checkpointFor(workflow: WorkflowPlan, waitingStepId: string): WorkflowCheckpoint {
  const waitingStep = workflow.steps.find(step => step.id === waitingStepId);
  const artifactIds = new Set([
    ...allArtifactIds(workflow),
    ...(waitingStep?.handoff?.target.artifactIds ?? []),
  ]);
  return {
    workflowId: workflow.id,
    waitingStepId,
    completedStepIds: workflow.steps.filter(step => step.status === 'completed').map(step => step.id),
    artifactIds: [...artifactIds],
    remainingStepIds: workflow.steps
      .filter(step => step.status === 'pending' && step.id !== waitingStepId)
      .map(step => step.id),
    editorState: waitingStep?.handoff?.target.editorState,
  };
}

export class WorkflowRunner {
  private readonly repository: ArtifactRepository;
  private readonly executors: ExecutorCatalog;
  private readonly environment: 'web' | 'electron';
  private readonly events = new WorkflowEventEmitter();
  private readonly now: () => number;

  constructor(options: WorkflowRunnerOptions = {}) {
    this.repository = options.artifacts ?? new InMemoryArtifactRepository();
    this.executors = options.executors ?? createDefaultExecutorCatalog();
    this.environment = options.environment ?? 'web';
    this.now = options.now ?? Date.now;
    if (options.onEvent) this.events.subscribe(options.onEvent);
  }

  subscribe(listener: WorkflowEventListener): () => void {
    return this.events.subscribe(listener);
  }

  async run(inputWorkflow: WorkflowPlan, signal = new AbortController().signal): Promise<WorkflowRunResult> {
    return this.runInternal(inputWorkflow, signal);
  }

  async resume(
    input: WorkflowResumeInput,
    signal = new AbortController().signal,
  ): Promise<WorkflowRunResult> {
    const { workflow, checkpoint, manualArtifacts } = input;
    if (checkpoint.workflowId !== workflow.id) {
      throw new Error('checkpoint가 현재 workflow와 일치하지 않습니다.');
    }
    const waitingStep = workflow.steps.find(step => step.id === checkpoint.waitingStepId);
    if (!waitingStep || waitingStep.status !== 'waiting_manual' || waitingStep.handoff?.status !== 'waiting') {
      throw new Error('재개할 수동 작업 checkpoint를 찾을 수 없습니다.');
    }
    const descriptor = getCapability(waitingStep.capabilityId);
    if (!descriptor) throw new Error(`등록되지 않은 capability입니다: ${waitingStep.capabilityId}`);
    const outputIssue = outputArtifactsIssue(descriptor, manualArtifacts);
    if (outputIssue) throw new Error(outputIssue);
    const completedIds = new Set(workflow.steps.filter(step => step.status === 'completed').map(step => step.id));
    if (checkpoint.completedStepIds.some(stepId => !completedIds.has(stepId))) {
      throw new Error('checkpoint의 완료 단계가 현재 workflow 상태와 일치하지 않습니다.');
    }

    const artifacts = manualArtifacts.map(artifact => ({ ...artifact, sourceStepId: waitingStep.id }));
    for (const artifact of artifacts) this.repository.add(artifact);
    return this.runInternal(workflow, signal, {
      stepId: waitingStep.id,
      artifactIds: artifacts.map(artifact => artifact.id),
    });
  }

  private async runInternal(
    inputWorkflow: WorkflowPlan,
    signal: AbortSignal,
    manualCompletion?: { stepId: string; artifactIds: string[] },
  ): Promise<WorkflowRunResult> {
    let workflow: WorkflowPlan = {
      ...inputWorkflow,
      steps: inputWorkflow.steps.map(step => ({
        ...step,
        dependsOn: [...step.dependsOn],
        inputArtifactIds: [...step.inputArtifactIds],
        outputArtifactIds: [...step.outputArtifactIds],
        parameters: { ...step.parameters },
      })),
    };
    const emit = (event: WorkflowEvent) => {
      workflow = reduceWorkflow(workflow, event, this.now());
      this.events.emit(event);
    };

    emit({ type: 'job.created', workflowId: workflow.id });
    if (signal.aborted) {
      emit({ type: 'job.cancelled', workflowId: workflow.id });
      return { workflow, artifacts: [] };
    }

    let orderedSteps: readonly WorkflowStep[];
    try {
      orderedSteps = resolveDependencyOrder(workflow.steps);
    } catch (error) {
      const failure = errorFrom(error);
      emit({ type: 'job.failed', workflowId: workflow.id, error: failure });
      return { workflow, artifacts: [] };
    }

    if (manualCompletion) {
      emit({
        type: 'step.completed',
        stepId: manualCompletion.stepId,
        artifactIds: manualCompletion.artifactIds,
      });
    }
    emit({ type: 'job.started', workflowId: workflow.id });
    for (const orderedStep of orderedSteps) {
      if (signal.aborted) {
        emit({ type: 'job.cancelled', workflowId: workflow.id });
        return { workflow, artifacts: listArtifacts(this.repository, allArtifactIds(workflow)) };
      }

      const step = workflow.steps.find(candidate => candidate.id === orderedStep.id)!;
      if (step.status === 'completed') continue;
      const stepsById = new Map(workflow.steps.map(candidate => [candidate.id, candidate]));
      const blockedBy = step.dependsOn.find(dependencyId => {
        const status = stepsById.get(dependencyId)?.status;
        return status === 'failed' || status === 'skipped' || status === 'cancelled';
      });
      if (blockedBy) {
        emit({
          type: 'step.skipped',
          stepId: step.id,
          reason: `dependency ${blockedBy}이(가) 완료되지 않아 건너뛰었습니다.`,
        });
        continue;
      }

      const descriptor = getCapability(step.capabilityId);
      if (!descriptor) {
        emit({
          type: 'step.failed',
          stepId: step.id,
          error: workflowError('capability.not_registered', `등록되지 않은 capability입니다: ${step.capabilityId}`),
        });
        continue;
      }
      const invalidDependency = step.dependsOn
        .map(dependencyId => stepsById.get(dependencyId))
        .find(dependency => dependency
          && !validateCapabilityChain(dependency.capabilityId, step.capabilityId).valid);
      if (invalidDependency) {
        const chainValidation = validateCapabilityChain(invalidDependency.capabilityId, step.capabilityId);
        emit({
          type: 'step.failed',
          stepId: step.id,
          error: workflowError(
            'workflow.chain_invalid',
            'message' in chainValidation
              ? chainValidation.message
              : 'capability 연결이 올바르지 않습니다.',
          ),
        });
        continue;
      }

      let inputArtifacts: readonly WorkflowArtifact[];
      try {
        const resolvedArtifacts = resolveStepInputArtifacts(step, stepsById, this.repository);
        inputArtifacts = step.inputArtifactIds.length > 0
          ? resolvedArtifacts
          : resolvedArtifacts.filter(artifact => artifactMatchesCapabilityInput(descriptor.id, artifact));
      } catch (error) {
        emit({ type: 'step.failed', stepId: step.id, error: errorFrom(error) });
        continue;
      }

      const validation = validateCapabilityRequest(step.capabilityId, {
        artifacts: inputArtifacts,
        parameters: step.parameters,
      });
      if (!validation.valid) {
        const firstIssue = validation.valid ? undefined : validation.issues[0];
        emit({
          type: 'step.failed',
          stepId: step.id,
          error: workflowError(
            firstIssue?.code ?? 'capability.not_registered',
            firstIssue?.message ?? `등록되지 않은 capability입니다: ${step.capabilityId}`,
          ),
        });
        continue;
      }

      if (descriptor.executionMode === 'unsupported') {
        emit({
          type: 'step.failed',
          stepId: step.id,
          error: workflowError('capability.unsupported', `현재 지원하지 않는 기능입니다: ${descriptor.title}`),
        });
        continue;
      }

      const executor = this.executors.get(descriptor.id);
      let hybridNeedsHandoff = descriptor.executionMode === 'hybrid';
      if (descriptor.executionMode === 'hybrid' && descriptor.requiresHandoff) {
        try {
          hybridNeedsHandoff = descriptor.requiresHandoff({
            artifacts: inputArtifacts,
            parameters: step.parameters,
          });
        } catch {
          // Predicate failures must fail closed so an unsafe automatic run cannot start.
          hybridNeedsHandoff = true;
        }
      }
      const shouldWaitForManual = descriptor.executionMode === 'manual'
        || (descriptor.executionMode === 'hybrid' && (hybridNeedsHandoff || !executor));

      if (shouldWaitForManual) {
        if (!descriptor.handoff) {
          emit({
            type: 'step.failed',
            stepId: step.id,
            error: workflowError('handoff.not_registered', `${descriptor.id} handoff가 등록되지 않았습니다.`),
          });
          continue;
        }
        const prepared = descriptor.handoff.prepare({
          artifactIds: inputArtifacts.map(artifact => artifact.id),
          parameters: step.parameters,
        });
        const handoff: HandoffState = {
          status: 'waiting',
          target: prepared,
          completionSignal: descriptor.handoff.completionSignal,
        };
        emit({ type: 'step.waiting_manual', stepId: step.id, handoff });
        return {
          workflow,
          artifacts: listArtifacts(this.repository, allArtifactIds(workflow)),
          checkpoint: checkpointFor(workflow, step.id),
        };
      }

      if (!executor) {
        emit({
          type: 'step.failed',
          stepId: step.id,
          error: workflowError('executor.not_registered', `${descriptor.id} executor가 등록되지 않았습니다.`),
        });
        continue;
      }

      emit({ type: 'step.started', stepId: step.id, label: descriptor.progressLabels.running });
      try {
        const result = await executor(
          { artifacts: inputArtifacts, parameters: step.parameters },
          {
            signal,
            artifacts: this.repository,
            environment: this.environment,
            reportProgress: progress => emit({ type: 'step.progress', stepId: step.id, progress }),
          },
        );
        if (signal.aborted) {
          emit({ type: 'job.cancelled', workflowId: workflow.id });
          return { workflow, artifacts: listArtifacts(this.repository, allArtifactIds(workflow)) };
        }
        const artifacts = result.artifacts.map(artifact => ({ ...artifact, sourceStepId: step.id }));
        const outputIssue = outputArtifactsIssue(descriptor, artifacts);
        if (outputIssue) throw new Error(outputIssue);
        for (const artifact of artifacts) this.repository.add(artifact);
        emit({ type: 'step.completed', stepId: step.id, artifactIds: artifacts.map(artifact => artifact.id) });
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          emit({ type: 'job.cancelled', workflowId: workflow.id });
          return { workflow, artifacts: listArtifacts(this.repository, allArtifactIds(workflow)) };
        }
        emit({ type: 'step.failed', stepId: step.id, error: errorFrom(error) });
      }
    }

    const artifacts = listArtifacts(this.repository, allArtifactIds(workflow));
    const completedCount = workflow.steps.filter(step => step.status === 'completed').length;
    const hasFailure = workflow.steps.some(step => step.status === 'failed' || step.status === 'skipped');
    const hasUnsupportedRequests = workflow.unsupportedRequests.length > 0;
    if (!hasFailure && !hasUnsupportedRequests) {
      emit({ type: 'job.completed', workflowId: workflow.id, artifactIds: artifacts.map(artifact => artifact.id) });
    } else if (completedCount > 0 || (!hasFailure && hasUnsupportedRequests)) {
      emit({ type: 'job.partial', workflowId: workflow.id, artifactIds: artifacts.map(artifact => artifact.id) });
    } else {
      const failedStep = workflow.steps.find(step => step.error);
      emit({
        type: 'job.failed',
        workflowId: workflow.id,
        error: failedStep?.error ?? workflowError('workflow.failed', 'workflow를 완료하지 못했습니다.'),
      });
    }
    return { workflow, artifacts };
  }
}
