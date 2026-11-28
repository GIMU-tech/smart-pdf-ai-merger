import type { AppTab } from '../../../app/navigation';

export const CAPABILITY_IDS = [
  'pdf.merge',
  'pdf.split',
  'pdf.outline',
  'pdf.compare',
  'print.preflight.review',
  'file.inspect',
  'image.resize',
  'image.stitch',
  'image.split',
  'html.collect',
  'gif.create',
  'video.toGif',
] as const;

export type CapabilityId = typeof CAPABILITY_IDS[number];
export type ExecutionMode = 'automatic' | 'manual' | 'hybrid' | 'unsupported';
export type ScalarValue = string | number | boolean | null;
export type CapabilityParameters = Readonly<Record<string, ScalarValue>>;

export type ArtifactKind = 'file' | 'image-set' | 'pdf-set' | 'report' | 'project';
export type ArtifactMetadataValue = ScalarValue | readonly ScalarValue[];

export type WorkflowArtifact = {
  id: string;
  kind: ArtifactKind;
  name: string;
  mimeType: string;
  size: number;
  blob?: Blob;
  localPath?: string;
  objectUrl?: string;
  sourceStepId?: string;
  metadata: Record<string, ArtifactMetadataValue>;
  createdAt: number;
};

export type ArtifactConstraint = {
  id: string;
  label: string;
  kinds: readonly ArtifactKind[];
  mimeTypes?: readonly string[];
  extensions?: readonly string[];
  minCount: number;
  maxCount?: number;
};

export type ParameterValueType = 'string' | 'number' | 'boolean';

export type ParameterDefinition = {
  type: ParameterValueType;
  description: string;
  enum?: readonly ScalarValue[];
  minimum?: number;
  maximum?: number;
  integer?: boolean;
  minLength?: number;
  maxLength?: number;
};

export type ParameterSchema = {
  properties: Readonly<Record<string, ParameterDefinition>>;
  required: readonly string[];
  additionalProperties: boolean;
};

export type CapabilityValidationIssueCode =
  | 'capability.not_registered'
  | 'capability.unsupported'
  | 'input.count'
  | 'input.kind'
  | 'input.format'
  | 'parameter.required'
  | 'parameter.unknown'
  | 'parameter.type'
  | 'parameter.range'
  | 'parameter.value'
  | 'parameter.combination'
  | 'preflight.profile_required'
  | 'preflight.profile_invalid';

export type CapabilityValidationIssue = {
  code: CapabilityValidationIssueCode;
  message: string;
  artifactId?: string;
  parameter?: string;
};

export type CapabilityValidationRequest = {
  artifacts: readonly WorkflowArtifact[];
  parameters: CapabilityParameters;
};

export type CapabilityValidationResult =
  | { valid: true; issues: readonly [] }
  | { valid: false; issues: readonly CapabilityValidationIssue[] };

export type CapabilityValidator = (
  request: CapabilityValidationRequest,
) => readonly CapabilityValidationIssue[];

export type CapabilityHandoffPredicate = (
  request: CapabilityValidationRequest,
) => boolean;

export type ProgressLabels = {
  queued: string;
  running: string;
  completed: string;
};

export type EditorTarget = {
  targetTab: Exclude<AppTab, 'home'>;
  targetMode?: string;
};

export type SerializedEditorState = Record<string, ScalarValue | readonly ScalarValue[]>;

export type HandoffPrepareInput = {
  artifactIds: readonly string[];
  parameters: CapabilityParameters;
};

export type PreparedHandoff = EditorTarget & {
  artifactIds: readonly string[];
  editorState: SerializedEditorState;
};

export type HandoffPreparer = (input: HandoffPrepareInput) => PreparedHandoff;

export type HandoffDescriptor = EditorTarget & {
  actionLabel: string;
  instruction: string;
  completionSignal: string;
  prepare: HandoffPreparer;
};

export type HandoffState = {
  status: 'waiting' | 'completed';
  target: PreparedHandoff;
  completionSignal: string;
  completedAt?: number;
};

export type StepProgress = {
  completed: number;
  total?: number;
  message?: string;
};

export type WorkflowError = {
  code: string;
  message: string;
  retryable: boolean;
};

export type WorkflowStatus =
  | 'planning'
  | 'needs_input'
  | 'ready'
  | 'running'
  | 'waiting_manual'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type StepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'waiting_manual'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export type WorkflowStep = {
  id: string;
  capabilityId: CapabilityId;
  executionMode: ExecutionMode;
  status: StepStatus;
  dependsOn: string[];
  inputArtifactIds: string[];
  outputArtifactIds: string[];
  parameters: Record<string, ScalarValue>;
  progress?: StepProgress;
  error?: WorkflowError;
  handoff?: HandoffState;
};

export type UnsupportedRequest = {
  description: string;
  requestedCapabilityId?: string;
  reason: string;
};

export type WorkflowPlan = {
  id: string;
  version: 1;
  conversationId: string;
  userIntent: string;
  summary: string;
  status: WorkflowStatus;
  steps: WorkflowStep[];
  unsupportedRequests: UnsupportedRequest[];
  createdAt: number;
  updatedAt: number;
};

export type WorkflowCheckpoint = {
  workflowId: string;
  waitingStepId: string;
  completedStepIds: string[];
  artifactIds: string[];
  remainingStepIds: string[];
  editorState?: SerializedEditorState;
};

export type ExecutorInput = {
  artifacts: readonly WorkflowArtifact[];
  parameters: CapabilityParameters;
};

export type ExecutorResult = {
  artifacts: readonly WorkflowArtifact[];
};

export type ArtifactRepository = {
  get: (artifactId: string) => WorkflowArtifact | undefined;
  add: (artifact: WorkflowArtifact) => void;
};

export type ExecutorContext = {
  signal: AbortSignal;
  reportProgress: (progress: StepProgress) => void;
  artifacts: ArtifactRepository;
  environment: 'web' | 'electron';
};

export type CapabilityExecutor = (
  input: ExecutorInput,
  context: ExecutorContext,
) => Promise<ExecutorResult>;

export type CapabilityDescriptor = {
  id: CapabilityId;
  version: number;
  title: string;
  description: string;
  executionMode: ExecutionMode;
  acceptedInputs: readonly ArtifactConstraint[];
  outputTypes: readonly ArtifactKind[];
  parameterSchema: ParameterSchema;
  validate: CapabilityValidator;
  execute?: CapabilityExecutor;
  editorTarget: EditorTarget;
  handoff?: HandoffDescriptor;
  requiresHandoff?: CapabilityHandoffPredicate;
  progressLabels: ProgressLabels;
  canChainTo: readonly CapabilityId[];
};
