import {
  getCapability,
  validateCapabilityChain,
  validateCapabilityRequest,
} from '../assistant/capabilities/capabilityRegistry';
import type {
  UnsupportedRequest,
  WorkflowArtifact,
  WorkflowPlan,
  WorkflowStep,
} from '../assistant/core/capabilityTypes';
import type { WorkPlan } from './workPlan';

export type AdaptWorkPlanOptions = {
  command: string;
  conversationId: string;
  files: readonly File[];
  unsupportedRequests?: readonly UnsupportedRequest[];
  createId?: () => string;
  now?: () => number;
};

export type AdaptedWorkPlan = {
  workflow: WorkflowPlan;
  initialArtifacts: WorkflowArtifact[];
};

export function getWorkflowPreflightIssue(adapted: AdaptedWorkPlan): string | null {
  const rootSteps = adapted.workflow.steps.filter(step => step.dependsOn.length === 0);
  if (rootSteps.length === 0) return '실행할 root 작업 단계가 없습니다.';
  for (const step of rootSteps) {
    const validation = validateCapabilityRequest(step.capabilityId, {
      artifacts: adapted.initialArtifacts,
      parameters: step.parameters,
    });
    if (!validation.valid) return validation.issues[0]?.message ?? '작업 입력을 확인해 주세요.';
  }
  return null;
}

export function formatWorkflowPreflightIssue(issue: string): string {
  const missingFile = /(?:파일|PDF|이미지|영상).*(?:입력|선택|첨부|1개 이상)/i.test(issue);
  return missingFile
    ? `${issue} 입력창의 클립 아이콘을 눌러 필요한 파일을 첨부해 주세요.`
    : `${issue} 파일은 정상적으로 첨부되어 있습니다. 검수 기준을 다시 적거나 기본 검수로 요청해 주세요.`;
}

function defaultId() {
  return crypto.randomUUID();
}

function artifactFromFile(file: File, createId: () => string, createdAt: number): WorkflowArtifact {
  return {
    id: createId(),
    kind: 'file',
    name: file.name,
    mimeType: file.type,
    size: file.size,
    blob: file,
    metadata: {
      lastModified: file.lastModified,
      source: 'conversation-attachment',
    },
    createdAt,
  };
}

function registryParameters(
  parameters: WorkPlan['steps'][number]['parameters'],
  capabilityId: WorkPlan['steps'][number]['tool'],
): Record<string, WorkPlan['steps'][number]['parameters'][string]> {
  const descriptor = getCapability(capabilityId);
  if (!descriptor) throw new Error(`등록되지 않은 capability입니다: ${capabilityId}`);
  const allowed = new Set(Object.keys(descriptor.parameterSchema.properties));
  return Object.fromEntries(Object.entries(parameters).filter(([key]) => allowed.has(key)));
}

function normalizedRegistryParameters(
  parameters: WorkPlan['steps'][number]['parameters'],
  capabilityId: WorkPlan['steps'][number]['tool'],
  command: string,
): Record<string, WorkPlan['steps'][number]['parameters'][string]> {
  const filtered = registryParameters(parameters, capabilityId);
  if (capabilityId !== 'print.preflight.review') return filtered;

  const localOnlyRequested = /(?:AI\s*(?:없이|미사용|사용하지|끄고|제외)|로컬(?:로)?\s*(?:기본\s*)?검수|로컬로만)/i.test(command);
  const defaultReviewRequested = /(?:비교\s*(?:자료|기준)|기준표|참고\s*자료).{0,10}(?:없|없이|제외)|(?:문서\s*)?(?:자체|기본)\s*검수/i.test(command);
  const explicitCriteria = /(?:검수\s*기준|비교\s*(?:자료|기준)|기준표|참고\s*자료|원본\s*정보|필수\s*문구|금지\s*문구|기대값|정확한\s*값)/i.test(command);

  if (localOnlyRequested) {
    filtered.aiReviewEnabled = false;
    delete filtered.aiReviewProvider;
  }
  if (defaultReviewRequested || !explicitCriteria) delete filtered.profileJson;
  return filtered;
}

export function adaptWorkPlanToWorkflow(
  plan: WorkPlan,
  options: AdaptWorkPlanOptions,
): AdaptedWorkPlan {
  const createId = options.createId ?? defaultId;
  const createdAt = (options.now ?? Date.now)();
  const workflowId = createId();
  const initialArtifacts = options.files.map(file => artifactFromFile(file, createId, createdAt));
  const initialArtifactIds = initialArtifacts.map(artifact => artifact.id);
  const stepIds = plan.steps.map(() => createId());
  const steps: WorkflowStep[] = plan.steps.map((step, index) => {
    const descriptor = getCapability(step.tool);
    if (!descriptor) throw new Error(`등록되지 않은 capability입니다: ${step.tool}`);
    if (new Set(step.dependsOn).size !== step.dependsOn.length
      || step.dependsOn.some(dependency => !Number.isSafeInteger(dependency)
        || dependency < 0 || dependency >= index)) {
      throw new Error(`${index + 1}단계 dependency가 올바르지 않습니다.`);
    }
    for (const dependency of step.dependsOn) {
      const validation = validateCapabilityChain(plan.steps[dependency].tool, descriptor.id);
      if ('message' in validation) throw new Error(validation.message);
    }
    return {
      id: stepIds[index],
      capabilityId: descriptor.id,
      executionMode: descriptor.executionMode,
      status: 'pending',
      dependsOn: step.dependsOn.map(dependency => stepIds[dependency]),
      inputArtifactIds: step.dependsOn.length === 0 ? initialArtifactIds : [],
      outputArtifactIds: [],
      parameters: normalizedRegistryParameters(step.parameters, descriptor.id, options.command),
    };
  });

  return {
    workflow: {
      id: workflowId,
      version: 1,
      conversationId: options.conversationId,
      userIntent: options.command,
      summary: plan.steps.length === 1 && plan.steps[0]?.tool === 'print.preflight.review'
        ? '인쇄물 제작 검수'
        : plan.summary,
      status: plan.needsClarification ? 'needs_input' : 'ready',
      steps,
      unsupportedRequests: [...(options.unsupportedRequests ?? [])],
      createdAt,
      updatedAt: createdAt,
    },
    initialArtifacts,
  };
}
