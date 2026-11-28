import type { AppTab } from '../../app/navigation';
import {
  createCapabilityManifest,
  getCapability,
  validateCapabilityChain,
} from '../assistant/capabilities/capabilityRegistry';
import type { CapabilityId, UnsupportedRequest } from '../assistant/core/capabilityTypes';
import type { ImageToolMode } from '../images/types';

export type WorkPlanScalar = string | number | boolean | null;

export type WorkPlanTool = CapabilityId;

export type WorkPlanStep = {
  tool: WorkPlanTool;
  parameters: Record<string, WorkPlanScalar>;
  dependsOn: number[];
};

export type WorkPlan = {
  version: 1;
  summary: string;
  steps: WorkPlanStep[];
  warnings: string[];
  needsClarification: boolean;
  question: string | null;
};

export type WorkPlanTarget = {
  tab: Exclude<AppTab, 'home'>;
  imageMode?: ImageToolMode;
};

export const WORK_PLAN_TOOL_TARGETS: Readonly<Record<WorkPlanTool, WorkPlanTarget>> = {
  'pdf.merge': { tab: 'merge' },
  'pdf.split': { tab: 'split' },
  'pdf.outline': { tab: 'outline' },
  'pdf.compare': { tab: 'compare' },
  'print.preflight.review': { tab: 'preflight' },
  'file.inspect': { tab: 'illustrator' },
  'image.resize': { tab: 'images', imageMode: 'resize' },
  'image.stitch': { tab: 'images', imageMode: 'stitch' },
  'image.split': { tab: 'images', imageMode: 'split' },
  'html.collect': { tab: 'images', imageMode: 'html' },
  'gif.create': { tab: 'gif' },
  'video.toGif': { tab: 'gif' },
};

const WORK_PLAN_TOOLS = new Set<WorkPlanTool>(
  Object.keys(WORK_PLAN_TOOL_TARGETS) as WorkPlanTool[],
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isScalar(value: unknown): value is WorkPlanScalar {
  return value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function parseWorkPlan(value: unknown, requireDependsOn: boolean): WorkPlan {
  if (!isRecord(value)
    || !hasExactKeys(value, ['version', 'summary', 'steps', 'warnings', 'needsClarification', 'question'])
    || value.version !== 1
    || typeof value.summary !== 'string'
    || !Array.isArray(value.steps)
    || value.steps.length < 1
    || value.steps.length > 4
    || !Array.isArray(value.warnings)
    || value.warnings.some(warning => typeof warning !== 'string')
    || typeof value.needsClarification !== 'boolean'
    || (value.question !== null && typeof value.question !== 'string')) {
    throw new Error('작업 계획 응답 형식이 올바르지 않습니다.');
  }

  const steps = value.steps.map((step, index) => {
    if (!isRecord(step)) {
      throw new Error('작업 계획 단계 형식이 올바르지 않습니다.');
    }
    const validStepKeys = hasExactKeys(step, ['tool', 'parameters', 'dependsOn'])
      || (!requireDependsOn && hasExactKeys(step, ['tool', 'parameters']));
    if (!validStepKeys
      || typeof step.tool !== 'string'
      || !WORK_PLAN_TOOLS.has(step.tool as WorkPlanTool)
      || !isRecord(step.parameters)
      || Object.values(step.parameters).some(parameter => !isScalar(parameter))) {
      throw new Error('작업 계획 단계 형식이 올바르지 않습니다.');
    }
    const dependsOn = step.dependsOn === undefined
      ? (index === 0 ? [] : [index - 1])
      : step.dependsOn;
    if (!Array.isArray(dependsOn)
      || new Set(dependsOn).size !== dependsOn.length
      || dependsOn.some(dependency => !Number.isSafeInteger(dependency) || dependency < 0 || dependency >= index)) {
      throw new Error('작업 계획 단계 dependency가 올바르지 않습니다.');
    }
    const descriptor = getCapability(step.tool);
    const allowedParameters = new Set(Object.keys(descriptor?.parameterSchema.properties ?? {}));
    if (Object.keys(step.parameters).some(key => !allowedParameters.has(key))) {
      throw new Error('작업 계획에 허용되지 않은 설정이 포함되어 있습니다.');
    }
    return {
      tool: step.tool as WorkPlanTool,
      parameters: step.parameters as Record<string, WorkPlanScalar>,
      dependsOn: [...dependsOn] as number[],
    };
  });

  for (const [index, step] of steps.entries()) {
    for (const dependencyIndex of step.dependsOn) {
      const validation = validateCapabilityChain(steps[dependencyIndex].tool, step.tool);
      if ('message' in validation) {
        throw new Error(`작업 계획 ${index + 1}단계 연결이 올바르지 않습니다. ${validation.message}`);
      }
    }
  }

  if (value.needsClarification && (typeof value.question !== 'string' || !value.question.trim())) {
    throw new Error('확인 질문이 누락되었습니다.');
  }

  return {
    version: 1,
    summary: value.summary,
    steps,
    warnings: value.warnings as string[],
    needsClarification: value.needsClarification,
    question: value.question as string | null,
  };
}

export type CompactConversationMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export type AssistantTurnResponse = {
  assistantMessage: string;
  plan: WorkPlan | null;
  needsClarification: boolean;
  question: string | null;
  unsupportedRequests: UnsupportedRequest[];
};

function parseUnsupportedRequest(value: unknown): UnsupportedRequest {
  if (!isRecord(value)
    || !hasExactKeys(value, ['description', 'requestedCapabilityId', 'reason'])
    || typeof value.description !== 'string'
    || (value.requestedCapabilityId !== null && typeof value.requestedCapabilityId !== 'string')
    || typeof value.reason !== 'string') {
    throw new Error('미지원 요청 응답 형식이 올바르지 않습니다.');
  }
  return {
    description: value.description,
    requestedCapabilityId: typeof value.requestedCapabilityId === 'string'
      ? value.requestedCapabilityId
      : undefined,
    reason: value.reason,
  };
}

export function parseAssistantTurnResponse(value: unknown): AssistantTurnResponse {
  if (!isRecord(value)
    || !hasExactKeys(value, [
      'assistantMessage', 'plan', 'needsClarification', 'question', 'unsupportedRequests',
    ])
    || typeof value.assistantMessage !== 'string'
    || !value.assistantMessage.trim()
    || typeof value.needsClarification !== 'boolean'
    || (value.question !== null && typeof value.question !== 'string')
    || !Array.isArray(value.unsupportedRequests)) {
    throw new Error('AI 대화 응답 형식이 올바르지 않습니다.');
  }
  if (value.needsClarification
    ? (typeof value.question !== 'string' || !value.question.trim() || value.plan !== null)
    : value.question !== null) {
    throw new Error('AI 확인 질문 응답이 올바르지 않습니다.');
  }
  return {
    assistantMessage: value.assistantMessage.trim(),
    plan: value.plan === null ? null : parseWorkPlan(value.plan, true),
    needsClarification: value.needsClarification,
    question: value.question as string | null,
    unsupportedRequests: value.unsupportedRequests.map(parseUnsupportedRequest),
  };
}

export function normalizeAssistantTurnForCommand(
  turn: AssistantTurnResponse,
  command: string,
): AssistantTurnResponse {
  const localOnlyRequested = /(?:AI\s*(?:없이|미사용|사용하지|끄고|제외)|로컬(?:로)?\s*(?:기본\s*)?검수|로컬로만)/i.test(command);
  const preflightRequested = /(?:사전\s*검수|제작\s*검수|로컬(?:로)?\s*(?:기본\s*)?검수)/i.test(command);
  const hasIndependentOperation = /(?:병합|분리|나누|아웃라인|인쇄용\s*변환|이미지\s*(?:크기|이어|자르)|GIF\s*(?:생성|변환))/i.test(command);
  if (!localOnlyRequested || !preflightRequested || hasIndependentOperation) return turn;

  const warnings = turn.plan?.warnings ?? [];
  return {
    assistantMessage: 'AI를 사용하지 않는 로컬 사전검수 계획을 준비했습니다.',
    plan: {
      version: 1,
      summary: '인쇄물 제작 검수',
      steps: [{
        tool: 'print.preflight.review',
        parameters: { aiReviewEnabled: false },
        dependsOn: [],
      }],
      warnings,
      needsClarification: false,
      question: null,
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: turn.unsupportedRequests.filter(request => !/AI\s*검수/i.test(request.description)),
  };
}

export function getAssistantApiBase(location: Pick<Location, 'protocol' | 'hostname' | 'origin'> = window.location) {
  if (location.protocol === 'file:') return 'http://localhost:8080';
  // Keep HTTP(S) calls on the page origin. Vite proxies /assistant in dev,
  // while directly served builds can legitimately use ports other than 8080.
  return location.origin;
}

export function workPlanTargetForTool(tool: WorkPlanTool): WorkPlanTarget {
  return WORK_PLAN_TOOL_TARGETS[tool];
}

export async function requestWorkPlan(command: string, files: File[]): Promise<WorkPlan> {
  const response = await fetch(`${getAssistantApiBase()}/assistant/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      command,
      files: files.map(file => ({ name: file.name, type: file.type, size: file.size })),
    }),
  });

  if (!response.ok) {
    throw new Error(`작업 계획 요청에 실패했습니다. (${response.status})`);
  }

  return parseWorkPlan(await response.json(), false);
}

export async function requestAssistantTurn(options: {
  conversationId: string;
  messages: readonly CompactConversationMessage[];
  files: readonly File[];
}): Promise<AssistantTurnResponse> {
  const response = await fetch(`${getAssistantApiBase()}/assistant/turn`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      conversationId: options.conversationId,
      messages: options.messages.slice(-12),
      attachments: options.files.map(file => ({
        name: file.name,
        mimeType: file.type,
        size: file.size,
      })),
      capabilityManifest: createCapabilityManifest(),
    }),
  });

  if (!response.ok) {
    let errorCode = '';
    try {
      const body = await response.json() as { error?: { code?: unknown } };
      errorCode = typeof body.error?.code === 'string' ? body.error.code : '';
    } catch {
      // 응답 본문을 읽을 수 없어도 상태 코드 기반 안내는 유지한다.
    }
    if (errorCode === 'invalid_model_response') {
      throw new Error('AI 응답 형식이 올바르지 않았습니다. 잠시 후 다시 시도해주세요.');
    }
    if (errorCode === 'planner_upstream_error' || errorCode === 'planner_unavailable') {
      throw new Error('AI 계획 서버가 일시적으로 응답하지 않았습니다. 잠시 후 다시 시도해주세요.');
    }
    throw new Error(`AI 대화 요청에 실패했습니다. (${response.status})`);
  }
  const turn = parseAssistantTurnResponse(await response.json());
  const command = [...options.messages].reverse().find(message => message.role === 'user')?.content ?? '';
  return normalizeAssistantTurnForCommand(turn, command);
}
