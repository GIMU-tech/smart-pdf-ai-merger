import type {
  ArtifactRepository,
  WorkflowArtifact,
  WorkflowStep,
} from '../core/capabilityTypes';

export class DependencyResolutionError extends Error {
  constructor(
    readonly code: 'workflow.dependency_missing' | 'workflow.dependency_cycle' | 'artifact.not_found',
    message: string,
  ) {
    super(message);
    this.name = 'DependencyResolutionError';
  }
}

export function resolveDependencyOrder(steps: readonly WorkflowStep[]): readonly WorkflowStep[] {
  const byId = new Map<string, WorkflowStep>();
  for (const step of steps) {
    if (byId.has(step.id)) {
      throw new DependencyResolutionError('workflow.dependency_cycle', `중복 workflow step ID입니다: ${step.id}`);
    }
    byId.set(step.id, step);
  }

  const indegree = new Map(steps.map(step => [step.id, 0]));
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    for (const dependencyId of step.dependsOn) {
      if (!byId.has(dependencyId)) {
        throw new DependencyResolutionError(
          'workflow.dependency_missing',
          `${step.id}의 dependency를 찾을 수 없습니다: ${dependencyId}`,
        );
      }
      indegree.set(step.id, (indegree.get(step.id) ?? 0) + 1);
      dependents.set(dependencyId, [...(dependents.get(dependencyId) ?? []), step.id]);
    }
  }

  const ready = steps.filter(step => indegree.get(step.id) === 0).map(step => step.id);
  const ordered: WorkflowStep[] = [];
  while (ready.length > 0) {
    const stepId = ready.shift()!;
    ordered.push(byId.get(stepId)!);
    for (const dependentId of dependents.get(stepId) ?? []) {
      const nextIndegree = (indegree.get(dependentId) ?? 0) - 1;
      indegree.set(dependentId, nextIndegree);
      if (nextIndegree === 0) ready.push(dependentId);
    }
  }

  if (ordered.length !== steps.length) {
    throw new DependencyResolutionError('workflow.dependency_cycle', 'workflow dependency에 순환이 있습니다.');
  }
  return ordered;
}

export function resolveStepInputArtifacts(
  step: WorkflowStep,
  stepsById: ReadonlyMap<string, WorkflowStep>,
  repository: ArtifactRepository,
): readonly WorkflowArtifact[] {
  const artifactIds = step.inputArtifactIds.length > 0
    ? step.inputArtifactIds
    : step.dependsOn.flatMap(dependencyId => stepsById.get(dependencyId)?.outputArtifactIds ?? []);
  const uniqueIds = [...new Set(artifactIds)];
  return uniqueIds.map(artifactId => {
    const artifact = repository.get(artifactId);
    if (!artifact) {
      throw new DependencyResolutionError('artifact.not_found', `artifact를 찾을 수 없습니다: ${artifactId}`);
    }
    return artifact;
  });
}
