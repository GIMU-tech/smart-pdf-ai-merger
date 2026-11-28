import {
  CAPABILITY_IDS,
  type ArtifactConstraint,
  type CapabilityDescriptor,
  type CapabilityId,
  type CapabilityParameters,
  type CapabilityValidationIssue,
  type CapabilityValidationRequest,
  type CapabilityValidationResult,
  type EditorTarget,
  type ExecutionMode,
  type HandoffDescriptor,
  type ParameterDefinition,
  type ParameterSchema,
  type ProgressLabels,
  type ScalarValue,
  type WorkflowArtifact,
} from '../core/capabilityTypes';
import { LAYER_EFFECT_DEFINITIONS } from '../../gif-studio/model/layerEffects';
import { GIF_PRESET_DEFINITIONS } from '../../gif-studio/model/presets';
import { parseInspectionProfileJson } from '../../preflight/inspectionProfile';

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'tif', 'tiff'] as const;
const PDF_MERGE_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'] as const;
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm'] as const;
const PDF_EXTENSIONS = ['pdf', 'ai'] as const;
const GIF_DESIGN_EXTENSIONS = ['png', 'svg', 'psd', 'pdf', 'ai', 'eps', 'html', 'htm'] as const;
const VIEWER_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] as const;
const GIF_REGION_PRESET_IDS = GIF_PRESET_DEFINITIONS.map(definition => definition.id);
const GIF_LAYER_EFFECT_IDS = LAYER_EFFECT_DEFINITIONS.map(definition => definition.id);

function parameters(
  properties: ParameterSchema['properties'] = {},
  required: readonly string[] = [],
): ParameterSchema {
  return { properties, required, additionalProperties: false };
}

function input(
  id: string,
  label: string,
  options: Omit<ArtifactConstraint, 'id' | 'label'>,
): ArtifactConstraint {
  return { id, label, ...options };
}

function progress(title: string): ProgressLabels {
  return {
    queued: `${title} 준비 중`,
    running: `${title} 처리 중`,
    completed: `${title} 완료`,
  };
}

function prepareFor(target: EditorTarget) {
  return ({ artifactIds, parameters: values }: {
    artifactIds: readonly string[];
    parameters: CapabilityParameters;
  }) => ({
    ...target,
    artifactIds: [...artifactIds],
    editorState: { ...values },
  });
}

function handoff(
  target: EditorTarget,
  actionLabel: string,
  instruction: string,
  completionSignal: string,
): HandoffDescriptor {
  return {
    ...target,
    actionLabel,
    instruction,
    completionSignal,
    prepare: prepareFor(target),
  };
}

function issue(
  code: CapabilityValidationIssue['code'],
  message: string,
  details: Pick<CapabilityValidationIssue, 'artifactId' | 'parameter'> = {},
): CapabilityValidationIssue {
  return { code, message, ...details };
}

function extensionOf(name: string) {
  const extension = name.split('.').pop()?.toLowerCase();
  return extension === name.toLowerCase() ? '' : extension || '';
}

function mimeMatches(actual: string, expected: string) {
  if (expected.endsWith('/*')) return actual.startsWith(expected.slice(0, -1));
  return actual === expected;
}

function artifactMatchesFormat(artifact: WorkflowArtifact, constraint: ArtifactConstraint) {
  if (artifact.kind !== 'file') return true;
  const hasFormatRules = Boolean(constraint.mimeTypes?.length || constraint.extensions?.length);
  if (!hasFormatRules) return true;
  const mimeMatch = Boolean(artifact.mimeType)
    && Boolean(constraint.mimeTypes?.some(expected => mimeMatches(artifact.mimeType.toLowerCase(), expected)));
  const extensionMatch = Boolean(constraint.extensions?.includes(extensionOf(artifact.name)));
  return mimeMatch || extensionMatch;
}

function descriptorAcceptsArtifact(
  descriptor: CapabilityDescriptor,
  artifact: WorkflowArtifact,
) {
  return descriptor.acceptedInputs.some(constraint => (
    constraint.kinds.includes(artifact.kind) && artifactMatchesFormat(artifact, constraint)
  ));
}

function validateInputs(
  constraints: readonly ArtifactConstraint[],
  artifacts: readonly WorkflowArtifact[],
): CapabilityValidationIssue[] {
  if (constraints.length === 0) {
    return artifacts.length === 0
      ? []
      : [issue('input.count', '이 기능은 파일 입력을 받지 않습니다.')];
  }

  const constraint = constraints[0];
  const issues: CapabilityValidationIssue[] = [];
  if (artifacts.length < constraint.minCount
    || (constraint.maxCount !== undefined && artifacts.length > constraint.maxCount)) {
    const maximum = constraint.maxCount === undefined ? '제한 없음' : `${constraint.maxCount}개`;
    issues.push(issue(
      'input.count',
      `${constraint.label} 입력은 ${constraint.minCount}개 이상, ${maximum} 이하여야 합니다.`,
    ));
  }

  for (const artifact of artifacts) {
    if (!constraint.kinds.includes(artifact.kind)) {
      issues.push(issue('input.kind', `${artifact.name}의 artifact 종류를 사용할 수 없습니다.`, {
        artifactId: artifact.id,
      }));
      continue;
    }
    if (!artifactMatchesFormat(artifact, constraint)) {
      issues.push(issue('input.format', `${artifact.name}의 파일 형식을 사용할 수 없습니다.`, {
        artifactId: artifact.id,
      }));
    }
  }
  return issues;
}

function validateParameterValue(
  name: string,
  value: ScalarValue,
  definition: ParameterDefinition,
): CapabilityValidationIssue[] {
  const issues: CapabilityValidationIssue[] = [];
  if (value === null || typeof value !== definition.type) {
    return [issue('parameter.type', `${name} 파라미터 형식이 올바르지 않습니다.`, { parameter: name })];
  }
  if (definition.enum && !definition.enum.includes(value)) {
    issues.push(issue('parameter.value', `${name} 파라미터 값이 허용 목록에 없습니다.`, { parameter: name }));
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)
      || (definition.integer && !Number.isInteger(value))
      || (definition.minimum !== undefined && value < definition.minimum)
      || (definition.maximum !== undefined && value > definition.maximum)) {
      issues.push(issue('parameter.range', `${name} 파라미터 범위가 올바르지 않습니다.`, { parameter: name }));
    }
  }
  if (typeof value === 'string'
    && ((definition.minLength !== undefined && value.length < definition.minLength)
      || (definition.maxLength !== undefined && value.length > definition.maxLength))) {
    issues.push(issue('parameter.range', `${name} 파라미터 길이가 올바르지 않습니다.`, { parameter: name }));
  }
  return issues;
}

function validateParameters(schema: ParameterSchema, values: CapabilityParameters) {
  const issues: CapabilityValidationIssue[] = [];
  for (const required of schema.required) {
    if (!(required in values) || values[required] === null || values[required] === '') {
      issues.push(issue('parameter.required', `${required} 파라미터가 필요합니다.`, { parameter: required }));
    }
  }
  for (const [name, value] of Object.entries(values)) {
    const definition = schema.properties[name];
    if (!definition) {
      if (!schema.additionalProperties) {
        issues.push(issue('parameter.unknown', `${name} 파라미터는 이 기능에서 지원하지 않습니다.`, {
          parameter: name,
        }));
      }
      continue;
    }
    issues.push(...validateParameterValue(name, value, definition));
  }
  return issues;
}

function defaultValidator(): readonly CapabilityValidationIssue[] {
  return [];
}

const stringParameter = (description: string, values?: readonly string[]): ParameterDefinition => ({
  type: 'string',
  description,
  enum: values,
});

const numberParameter = (
  description: string,
  minimum = 0,
  maximum?: number,
): ParameterDefinition => ({ type: 'number', description, minimum, maximum });

const integerParameter = (
  description: string,
  minimum = 0,
  maximum?: number,
): ParameterDefinition => ({ type: 'number', description, minimum, maximum, integer: true });

const booleanParameter = (description: string): ParameterDefinition => ({ type: 'boolean', description });

const pdfInput = (minCount: number, maxCount?: number) => input('pdf-files', 'PDF 파일', {
  kinds: ['file', 'pdf-set'],
  mimeTypes: ['application/pdf'],
  extensions: PDF_EXTENSIONS,
  minCount,
  maxCount,
});

const imageInput = (minCount: number, maxCount?: number) => input('image-files', '이미지 파일', {
  kinds: ['file', 'image-set'],
  mimeTypes: ['image/*'],
  extensions: IMAGE_EXTENSIONS,
  minCount,
  maxCount,
});

const outputName = stringParameter('확장자를 제외한 결과 파일 이름');
const imageFormat = stringParameter('결과 이미지 형식', ['png', 'jpeg', 'webp', 'avif', 'gif', 'tiff']);

const INITIAL_CAPABILITIES: readonly CapabilityDescriptor[] = [
  {
    id: 'pdf.merge', version: 1, title: 'PDF 병합',
    description: 'PDF, PDF 호환 AI 및 이미지 파일을 순서대로 하나의 PDF로 병합합니다.',
    executionMode: 'automatic',
    acceptedInputs: [input('merge-files', '병합 파일', {
      kinds: ['file', 'pdf-set'],
      mimeTypes: [
        'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/svg+xml',
      ],
      extensions: [...PDF_EXTENSIONS, ...PDF_MERGE_IMAGE_EXTENSIONS], minCount: 2,
    })],
    outputTypes: ['file'],
    parameterSchema: parameters({ outputName }), validate: defaultValidator,
    editorTarget: { targetTab: 'merge' }, progressLabels: progress('PDF 병합'),
    canChainTo: ['pdf.split', 'pdf.outline', 'pdf.compare', 'print.preflight.review', 'file.inspect'],
  },
  {
    id: 'pdf.split', version: 1, title: 'PDF 분리',
    description: 'PDF를 페이지별 PDF 파일로 분리합니다.', executionMode: 'automatic',
    acceptedInputs: [pdfInput(1, 1)], outputTypes: ['file'],
    parameterSchema: parameters({ outputName, nameRule: stringParameter('페이지별 파일명 규칙') }),
    validate: defaultValidator, editorTarget: { targetTab: 'split' }, progressLabels: progress('PDF 분리'),
    canChainTo: ['pdf.merge', 'pdf.outline', 'file.inspect'],
  },
  {
    id: 'pdf.outline', version: 1, title: '인쇄용 PDF 변환',
    description: 'PDF를 인쇄 전달용 아웃라인 결과로 변환합니다.', executionMode: 'automatic',
    acceptedInputs: [pdfInput(1, 1)], outputTypes: ['file'],
    parameterSchema: parameters({ outputName }), validate: defaultValidator,
    editorTarget: { targetTab: 'outline' }, progressLabels: progress('인쇄용 PDF 변환'),
    canChainTo: ['pdf.compare', 'print.preflight.review', 'file.inspect'],
  },
  {
    id: 'pdf.compare', version: 3, title: 'PDF 비교',
    description: 'Before/After PDF를 로컬 정렬·측정한 뒤 전체 페이지를 AI가 독립 대조하고 의미 있는 인쇄물 변경을 찾습니다.', executionMode: 'automatic',
    acceptedInputs: [pdfInput(2, 2)], outputTypes: ['report'],
    parameterSchema: parameters({
      outputName,
      sensitivity: numberParameter('로컬 힌트 민감도(%)', 1, 100),
      timeoutMs: numberParameter('비교 제한 시간(ms)', 1000, 3600000),
      wholeDocumentAiEnabled: booleanParameter('전체 Before/After AI 비교 사용 여부'),
      wholeDocumentAiProvider: stringParameter('전체 비교 AI 제공자', ['configured', 'codex_bridge', 'openai']),
      aiReviewEnabled: booleanParameter('결정론적 결과를 보존한 AI 판정 보강 사용 여부'),
      aiReviewPolicy: stringParameter('AI 판정 보강 정책', ['false-positive-first', 'balanced']),
    }),
    validate: defaultValidator, editorTarget: { targetTab: 'compare' }, progressLabels: progress('PDF 비교'),
    canChainTo: [],
  },
  {
    id: 'print.preflight.review', version: 1, title: '인쇄물 제작 검수',
    description: 'PDF만으로 오타·띄어쓰기 등 기본 검수를 실행하고, 기준표가 있으면 필수 문구·값·숫자 대조를 추가합니다.',
    executionMode: 'hybrid',
    acceptedInputs: [pdfInput(1, 1)], outputTypes: ['report'],
    parameterSchema: parameters({
      profileJson: {
        ...stringParameter('InspectionProfile schemaVersion 1 JSON 문자열'),
        minLength: 1,
        maxLength: 262_144,
      },
      aiReviewEnabled: booleanParameter('맞춤법, 띄어쓰기 및 의미 검수 AI 보조 사용 여부'),
      aiReviewProvider: stringParameter('전체 문서 AI 검수 제공자', ['configured', 'codex_bridge', 'openai']),
      outputName,
    }),
    validate: request => {
      const profileJson = request.parameters.profileJson;
      if (profileJson === undefined || profileJson === null || profileJson === '') return [];
      if (typeof profileJson !== 'string') return [];
      try {
        parseInspectionProfileJson(profileJson);
        return [];
      } catch (error) {
        return [issue(
          'preflight.profile_invalid',
          error instanceof Error ? error.message : '검수 프로필 JSON이 올바르지 않습니다.',
          { parameter: 'profileJson' },
        )];
      }
    },
    editorTarget: { targetTab: 'preflight' },
    handoff: handoff(
      { targetTab: 'preflight' },
      '필수정보 기준 입력하기',
      '인쇄물 제작 검수를 시작하려면 최소 한 개 이상의 검수 규칙을 입력해 주세요.',
      'preflight.profile.confirmed',
    ),
    requiresHandoff: () => false,
    progressLabels: progress('인쇄물 제작 검수'), canChainTo: [],
  },
  {
    id: 'file.inspect', version: 1, title: '파일 검수',
    description: 'PDF, AI, PSD 또는 이미지 파일을 뷰어에서 직접 검수합니다.', executionMode: 'manual',
    acceptedInputs: [input('inspection-file', '검수 파일', {
      kinds: ['file'],
      mimeTypes: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/svg+xml'],
      extensions: ['pdf', 'ai', 'eps', 'psd', 'svg', ...VIEWER_IMAGE_EXTENSIONS], minCount: 1, maxCount: 1,
    })],
    outputTypes: [], parameterSchema: parameters(), validate: defaultValidator,
    editorTarget: { targetTab: 'illustrator' },
    handoff: handoff(
      { targetTab: 'illustrator' }, '뷰어에서 파일 직접 검수하기',
      '뷰어에서 확대·레이어·텍스트 상태를 직접 확인해주세요.', 'viewer.inspection.completed',
    ),
    progressLabels: progress('파일 검수'), canChainTo: [],
  },
  {
    id: 'image.resize', version: 1, title: '이미지 크기 변경',
    description: '이미지의 가로 크기를 지정 값으로 일괄 변경합니다.', executionMode: 'automatic',
    acceptedInputs: [imageInput(1)], outputTypes: ['file'],
    parameterSchema: parameters({
      width: numberParameter('결과 이미지 가로 크기(px)', 1, 32768), outputFormat: imageFormat,
      quality: numberParameter('출력 품질', 1, 100), preventUpscale: booleanParameter('원본보다 확대하지 않음'),
    }, ['width']),
    validate: defaultValidator, editorTarget: { targetTab: 'images', targetMode: 'resize' },
    progressLabels: progress('이미지 크기 변경'), canChainTo: ['image.stitch', 'image.split', 'gif.create'],
  },
  {
    id: 'image.stitch', version: 1, title: '이미지 이어붙이기',
    description: '여러 이미지를 세로 또는 가로로 이어 붙입니다.', executionMode: 'automatic',
    acceptedInputs: [imageInput(2)], outputTypes: ['file'],
    parameterSchema: parameters({
      direction: stringParameter('이어붙일 방향', ['vertical', 'horizontal']),
      width: numberParameter('세로 병합 기준 폭 또는 가로 병합 기준 높이(px)', 1, 32768),
      outputFormat: imageFormat, quality: numberParameter('출력 품질', 1, 100),
    }, ['direction', 'width']),
    validate: defaultValidator, editorTarget: { targetTab: 'images', targetMode: 'stitch' },
    progressLabels: progress('이미지 이어붙이기'), canChainTo: ['image.split', 'gif.create'],
  },
  {
    id: 'image.split', version: 1, title: '긴 이미지 분할',
    description: '긴 이미지를 고정, 흐름 탐색, AI 탐색 또는 수동 절단선으로 나눕니다.', executionMode: 'hybrid',
    acceptedInputs: [imageInput(1, 1)], outputTypes: ['file'],
    parameterSchema: parameters({
      strategy: stringParameter('분할 방식', ['fixed', 'flow', 'ai-flow', 'manual']),
      axis: stringParameter('분할 축', ['vertical', 'horizontal']),
      maxPixels: numberParameter('조각의 최대 픽셀', 100, 32768),
      outputFormat: imageFormat,
    }),
    validate: defaultValidator, editorTarget: { targetTab: 'images', targetMode: 'split' },
    handoff: handoff(
      { targetTab: 'images', targetMode: 'split' }, '이미지 자르기 위치 직접 확인하기',
      '이미지 자르기 화면에서 절단 위치를 확인하거나 직접 선택해주세요.', 'image.split.selection.completed',
    ),
    requiresHandoff: request => !['fixed', 'flow', 'ai-flow'].includes(String(request.parameters.strategy || '')),
    progressLabels: progress('긴 이미지 분할'), canChainTo: ['image.stitch', 'gif.create'],
  },
  {
    id: 'html.collect', version: 1, title: 'HTML 이미지 수집',
    description: 'HTML 파일 또는 HTML 원문에서 이미지 링크를 수집합니다.', executionMode: 'hybrid',
    acceptedInputs: [input('html-source', 'HTML 파일', {
      kinds: ['file'], mimeTypes: ['text/html'], extensions: ['html', 'htm'], minCount: 0, maxCount: 1,
    })],
    outputTypes: ['file', 'report'],
    parameterSchema: parameters({
      htmlText: stringParameter('직접 입력한 HTML 원문'), baseUrl: stringParameter('상대 URL 해석 기준 주소'),
      createCombinedImage: booleanParameter('수집 이미지를 합친 결과 생성 여부'), outputFormat: imageFormat,
    }),
    validate: defaultValidator,
    editorTarget: { targetTab: 'images', targetMode: 'html' },
    handoff: handoff(
      { targetTab: 'images', targetMode: 'html' }, 'HTML 수집 화면에서 원본 확인하기',
      'HTML 원문과 기준 URL을 확인한 뒤 수집을 계속해주세요.', 'html.collect.source.confirmed',
    ),
    requiresHandoff: request => request.artifacts.length === 0 && !String(request.parameters.htmlText || '').trim(),
    progressLabels: progress('HTML 이미지 수집'), canChainTo: ['image.resize', 'image.stitch', 'gif.create'],
  },
  {
    id: 'gif.create', version: 1, title: 'GIF 만들기',
    description: '이미지, 영상 또는 문서 장면을 편집 가능한 GIF 프로젝트로 만듭니다.', executionMode: 'hybrid',
    acceptedInputs: [input('gif-source', 'GIF 소스 파일', {
      kinds: ['file', 'image-set', 'pdf-set', 'project'],
      mimeTypes: ['image/png', 'image/svg+xml', 'text/html', 'video/*', 'application/pdf'],
      extensions: [...GIF_DESIGN_EXTENSIONS, ...VIDEO_EXTENSIONS], minCount: 1,
    })],
    outputTypes: ['file', 'project'],
    parameterSchema: parameters({
      width: integerParameter('GIF 출력 폭(px)', 2, 1600), fps: integerParameter('초당 프레임 수', 1, 60),
      loop: booleanParameter('반복 재생 여부'),
      presetId: stringParameter('선택 영역에 준비할 영역 프리셋', GIF_REGION_PRESET_IDS),
      effectId: stringParameter('선택 레이어에 준비할 레이어 효과', GIF_LAYER_EFFECT_IDS),
      targetLayer: { ...stringParameter('대상 레이어의 정확한 이름 또는 ID'), maxLength: 128 },
      durationMs: integerParameter('효과 재생 시간(ms)', 600, 4000),
      countFrom: numberParameter('카운트업 시작값', -1_000_000_000_000, 1_000_000_000_000),
      countTo: numberParameter('카운트업 종료값', -1_000_000_000_000, 1_000_000_000_000),
      prefix: { ...stringParameter('카운트업 접두사'), maxLength: 64 },
      suffix: { ...stringParameter('카운트업 접미사'), maxLength: 64 },
    }),
    validate: request => request.parameters.presetId && request.parameters.effectId
      ? [issue('parameter.combination', '영역 preset과 레이어 effect는 한 번에 하나만 선택해야 합니다.')]
      : [],
    editorTarget: { targetTab: 'gif' },
    handoff: handoff(
      { targetTab: 'gif' }, 'GIF 편집기에서 영역과 모션 선택하기',
      'GIF 편집기에서 사용할 영역, 레이어, 모션을 확인해주세요.', 'gif.project.confirmed',
    ),
    requiresHandoff: () => true,
    progressLabels: progress('GIF 만들기'), canChainTo: [],
  },
  {
    id: 'video.toGif', version: 1, title: '영상을 GIF로 변환',
    description: '영상 구간을 선택해 GIF로 변환합니다.', executionMode: 'hybrid',
    acceptedInputs: [input('video-source', '영상 파일', {
      kinds: ['file'], mimeTypes: ['video/*'], extensions: VIDEO_EXTENSIONS, minCount: 1, maxCount: 1,
    })],
    outputTypes: ['file', 'project'],
    parameterSchema: parameters({
      startSeconds: numberParameter('변환 시작 시각(초)', 0), endSeconds: numberParameter('변환 종료 시각(초)', 0),
      width: integerParameter('GIF 출력 폭(px)', 2, 1600), fps: integerParameter('초당 프레임 수', 1, 60),
      loop: booleanParameter('반복 재생 여부'),
    }),
    validate: request => {
      const start = request.parameters.startSeconds;
      const end = request.parameters.endSeconds;
      if (typeof start !== 'number' || typeof end !== 'number') return [];
      if (end <= start) {
        return [issue('parameter.combination', 'endSeconds는 startSeconds보다 커야 합니다.', { parameter: 'endSeconds' })];
      }
      return end - start > 15
        ? [issue('parameter.combination', '영상 GIF 구간은 15초 이하여야 합니다.', { parameter: 'endSeconds' })]
        : [];
    },
    editorTarget: { targetTab: 'gif' },
    handoff: handoff(
      { targetTab: 'gif' }, 'GIF 편집기에서 영상 구간 선택하기',
      '긴 영상에서 GIF로 만들 시작·종료 구간을 선택해주세요.', 'video.gif.range.confirmed',
    ),
    requiresHandoff: request => typeof request.parameters.startSeconds !== 'number'
      || typeof request.parameters.endSeconds !== 'number',
    progressLabels: progress('영상 GIF 변환'), canChainTo: [],
  },
] as const;

const registry = new Map<CapabilityId, CapabilityDescriptor>();
for (const descriptor of INITIAL_CAPABILITIES) {
  if (registry.has(descriptor.id)) throw new Error(`중복 capability 등록: ${descriptor.id}`);
  registry.set(descriptor.id, descriptor);
}

export class CapabilityRegistryError extends Error {
  readonly code = 'capability.not_registered';

  constructor(readonly capabilityId: string) {
    super(`등록되지 않은 capability입니다: ${capabilityId}`);
    this.name = 'CapabilityRegistryError';
  }
}

export function isCapabilityId(value: string): value is CapabilityId {
  return (CAPABILITY_IDS as readonly string[]).includes(value);
}

export function listCapabilities(): readonly CapabilityDescriptor[] {
  return [...registry.values()];
}

export type CapabilityManifest = {
  version: 1;
  capabilities: Array<{
    id: string;
    title: string;
    description: string;
    executionMode: ExecutionMode;
    acceptedInputs: Array<{
      kinds: ArtifactConstraint['kinds'][number][];
      mimeTypes: string[];
      extensions: string[];
      minCount: number;
      maxCount: number | null;
    }>;
    outputTypes: string[];
    parameters: Array<{
      name: string;
      type: ParameterDefinition['type'];
      description: string;
      required: boolean;
      enum: ScalarValue[] | null;
      minimum: number | null;
      maximum: number | null;
    }>;
    canChainTo: string[];
  }>;
};

/**
 * Planner에는 executor, editor target, 함수, 파일 내용을 제외한 순수 데이터만 보낸다.
 */
export function createCapabilityManifest(): CapabilityManifest {
  return {
    version: 1,
    capabilities: listCapabilities().map(descriptor => ({
      id: descriptor.id,
      title: descriptor.title,
      description: descriptor.description,
      executionMode: descriptor.executionMode,
      acceptedInputs: descriptor.acceptedInputs.map(constraint => ({
        kinds: [...constraint.kinds],
        mimeTypes: [...(constraint.mimeTypes ?? [])],
        extensions: [...(constraint.extensions ?? [])],
        minCount: constraint.minCount,
        maxCount: constraint.maxCount ?? null,
      })),
      outputTypes: [...descriptor.outputTypes],
      parameters: Object.entries(descriptor.parameterSchema.properties).map(([name, definition]) => ({
        name,
        type: definition.type,
        description: definition.description,
        required: descriptor.parameterSchema.required.includes(name),
        enum: definition.enum ? [...definition.enum] : null,
        minimum: definition.minimum ?? null,
        maximum: definition.maximum ?? null,
      })),
      canChainTo: [...descriptor.canChainTo],
    })),
  };
}

export function getCapability(capabilityId: string): CapabilityDescriptor | undefined {
  return isCapabilityId(capabilityId) ? registry.get(capabilityId) : undefined;
}

export function artifactMatchesCapabilityInput(
  capabilityId: string,
  artifact: WorkflowArtifact,
): boolean {
  const descriptor = getCapability(capabilityId);
  return descriptor ? descriptorAcceptsArtifact(descriptor, artifact) : false;
}

export function validateCapabilityChain(
  sourceCapabilityId: string,
  targetCapabilityId: string,
): { valid: true } | { valid: false; message: string } {
  const source = getCapability(sourceCapabilityId);
  const target = getCapability(targetCapabilityId);
  if (!source || !target) {
    return {
      valid: false,
      message: `등록되지 않은 capability 연결입니다: ${sourceCapabilityId} -> ${targetCapabilityId}`,
    };
  }
  if (!source.canChainTo.includes(target.id)) {
    return {
      valid: false,
      message: `${source.id} 결과는 ${target.id} 단계로 연결할 수 없습니다.`,
    };
  }
  const acceptedKinds = new Set(target.acceptedInputs.flatMap(constraint => constraint.kinds));
  if (!source.outputTypes.some(kind => acceptedKinds.has(kind))) {
    return {
      valid: false,
      message: `${source.id} 출력 artifact는 ${target.id} 입력 형식과 호환되지 않습니다.`,
    };
  }
  return { valid: true };
}

export function requireCapability(capabilityId: string): CapabilityDescriptor {
  const descriptor = getCapability(capabilityId);
  if (!descriptor) throw new CapabilityRegistryError(capabilityId);
  return descriptor;
}

export function resolveExecutionMode(capabilityId: string): ExecutionMode {
  return getCapability(capabilityId)?.executionMode ?? 'unsupported';
}

export function isCapabilitySupported(capabilityId: string): capabilityId is CapabilityId {
  const descriptor = getCapability(capabilityId);
  return Boolean(descriptor && descriptor.executionMode !== 'unsupported');
}

export function validateCapabilityRequest(
  capabilityId: string,
  request: CapabilityValidationRequest,
): CapabilityValidationResult {
  const descriptor = getCapability(capabilityId);
  if (!descriptor) {
    return {
      valid: false,
      issues: [issue('capability.not_registered', `등록되지 않은 capability입니다: ${capabilityId}`)],
    };
  }
  if (descriptor.executionMode === 'unsupported') {
    return {
      valid: false,
      issues: [issue('capability.unsupported', `현재 지원하지 않는 기능입니다: ${descriptor.title}`)],
    };
  }

  const issues = [
    ...validateInputs(descriptor.acceptedInputs, request.artifacts),
    ...validateParameters(descriptor.parameterSchema, request.parameters),
    ...descriptor.validate(request),
  ];
  return issues.length === 0 ? { valid: true, issues: [] } : { valid: false, issues };
}

export { INITIAL_CAPABILITIES };
