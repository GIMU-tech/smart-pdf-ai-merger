# GANI FLOW 대화형 자동 작업 시스템 총기획

## 1. 문서 목적

이 문서는 GANI FLOW의 자연어 입력 기능을 단순 메뉴 추천에서 대화형 작업 수행 시스템으로 확장하기 위한 전체 구현 기준이다.

목표는 다음 세 가지 작업 방식을 동시에 제공하는 것이다.

1. 사용자가 기존 기능 화면에서 직접 작업한다.
2. 사용자가 대화창에서 자연어로 요청하면 가능한 작업을 자동 수행한다.
3. AI가 수행할 수 없는 시각적·편집적 판단 지점에서는 완료된 결과를 들고 기존 편집기로 이동해 직접 이어서 작업하고, 필요하면 다시 AI에게 남은 작업을 맡긴다.

이 문서는 향후 신규 기능에도 같은 구조를 적용하기 위한 장기 기준이며, 단계별 서브에이전트 작업 지시의 source of truth로 사용한다.

## 2. 현재 상태

현재 구현은 다음 수준이다.

- 홈에서 자연어 명령과 파일 메타데이터를 NVIDIA NIM에 보낸다.
- NIM이 최대 네 단계의 `WorkPlan`을 반환한다.
- 서버와 클라이언트가 허용된 tool과 scalar parameter를 검증한다.
- AI 요청 실패 시 기존 정규식 기반 로컬 추천으로 돌아간다.
- 첫 단계의 파일과 일부 이미지 설정을 기존 기능 화면으로 전달한다.
- 실제 다단계 자동 실행, 대화 기록, 단계 진행 이벤트, 결과 artifact 연결, 수동 handoff 후 재개는 아직 없다.

관련 코드:

- `lib/nimWorkPlanner.cjs`
- `server.cjs`의 `/assistant/plan`
- `src/features/home/workPlan.ts`
- `src/features/home/workHandoff.ts`
- `src/App.tsx`의 홈 명령 UI와 `openFirstHomeStep`
- `src/features/images/imageClient.ts`

## 3. 제품 목표

### 3.1 직접 작업을 보존한다

AI 대화창은 기존 기능을 대체하지 않는다. 좌측 네비게이션, 홈 기능 바로가기, 세부 설정이 있는 각 편집 화면을 유지한다.

사용자는 상황에 따라 다음을 선택할 수 있다.

- 빠른 단일 작업: 기존 기능 화면에서 직접 처리
- 여러 기능 연결: AI 대화창에서 자동 처리
- 정밀 보정: AI가 만든 결과를 편집기에서 직접 수정
- 반복 작업: 직접 설정한 상태를 AI에게 넘겨 후속 작업 자동화

### 3.2 AI는 가능한 부분만 정확히 수행한다

AI는 존재하지 않는 기능을 수행한다고 말하지 않는다. Capability Registry가 현재 기능의 실제 지원 여부를 결정한다.

### 3.3 중간 결과를 잃지 않는다

자동화가 중간에 멈추더라도 완료된 결과, 적용한 설정, 남은 단계가 보존되어야 한다.

### 3.4 새 기능이 자동화 체계에 자연스럽게 편입된다

신규 기능은 별도의 자연어 분기문을 계속 추가하는 방식이 아니라 capability descriptor와 executor를 등록하는 방식으로 확장한다.

## 4. 비목표

1차 구현에서 다음은 목표가 아니다.

- 브라우저를 닫아도 서버에서 무기한 실행되는 완전한 클라우드 작업 큐
- LLM이 임의 코드나 셸 명령을 생성해 실행하는 범용 에이전트
- 지원하지 않는 디자인 기능을 AI가 즉석에서 새로 구현하는 기능
- 모든 시각적 판단을 자동으로 확정하는 기능
- 기존 수동 편집 화면 제거

## 5. 사용자 경험

### 5.1 완전 자동 작업

사용자:

> 이미지 2개를 860px로 맞춘 다음 세로로 이어 붙여줘.

대화창:

1. 파일과 요청 확인
2. `이미지 크기 변경 중 · 1/2`
3. `크기 변경 완료`
4. `세로 이어붙이는 중 · 2/2`
5. 최종 이미지 미리보기와 다운로드 제공
6. `이어붙이기 편집기에서 열기` 제공

### 5.2 직접 작업 handoff

사용자:

> 이미지를 860px로 맞추고 글자를 선택해서 번쩍이는 GIF로 만들어줘.

대화창:

1. 이미지 크기 변경 자동 완료
2. 글자 영역 선택 단계에서 멈춤
3. 완료된 이미지와 남은 작업 표시
4. `GIF 편집기에서 글자 영역 선택하기` 버튼 제공
5. 편집기에는 파일과 텍스트 번쩍임 preset을 미리 적용
6. 사용자가 영역을 선택
7. `AI에게 나머지 작업 맡기기`로 GIF 렌더와 내보내기 재개

### 5.3 일부 미지원 작업

사용자:

> PDF를 병합한 뒤 이메일로 보내줘.

대화창:

1. PDF 병합 완료
2. 이메일 전송은 미지원이라고 안내
3. 병합된 PDF 결과 카드 제공
4. 존재하지 않는 이메일 기능 화면은 열지 않음

### 5.4 의존하는 미지원 작업

사용자:

> 배경을 제거하고 제거된 제품만 GIF로 회전시켜줘.

배경 제거 기능이 없다면 회전 GIF는 배경 제거 결과에 의존하므로 실행하지 않는다.

대화창:

> 배경 제거 기능은 현재 지원하지 않습니다. 이후 GIF 작업이 배경 제거 결과에 의존하므로 자동 작업을 시작하지 않았습니다.

## 6. 기능 지원 분류

모든 capability는 다음 실행 방식 중 하나를 가진다.

```ts
type ExecutionMode = 'automatic' | 'manual' | 'hybrid' | 'unsupported';
```

### `automatic`

사용자 개입 없이 실행하고 artifact를 반환할 수 있다.

### `manual`

기능은 존재하지만 사용자 판단과 편집기 조작이 핵심이라 자동 실행하지 않는다.

### `hybrid`

파일 준비, 기본 설정, 전처리는 자동으로 수행하고 시각적 선택을 사용자에게 넘긴 뒤 다시 자동 실행할 수 있다.

### `unsupported`

현재 앱에 기능이 없으며 자동 또는 수동 화면으로도 제공할 수 없다.

## 7. Capability Registry

Capability Registry는 LLM보다 우선하는 실제 기능 목록이다.

```ts
type CapabilityDescriptor = {
  id: CapabilityId;
  version: number;
  title: string;
  description: string;
  executionMode: ExecutionMode;
  acceptedInputs: ArtifactConstraint[];
  outputTypes: ArtifactKind[];
  parameterSchema: ParameterSchema;
  validate: CapabilityValidator;
  execute?: CapabilityExecutor;
  handoff?: HandoffDescriptor;
  progressLabels: ProgressLabels;
  canChainTo: CapabilityId[];
};
```

Registry가 담당하는 일:

- 사용 가능한 기능 목록 제공
- 입력 파일 형식과 개수 검증
- 파라미터 범위 검증
- 자동 실행 가능 여부 판단
- 편집 화면 handoff 판단
- 앞 단계 출력과 다음 단계 입력 호환성 판단
- NIM system prompt에 전달할 최소 기능 요약 생성
- 미지원 또는 오래된 capability 차단

## 8. Workflow 데이터 모델

현재의 단순 `WorkPlan`을 실행 가능한 workflow로 확장한다.

```ts
type WorkflowPlan = {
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

type WorkflowStep = {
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
```

Workflow 상태:

```ts
type WorkflowStatus =
  | 'planning'
  | 'needs_input'
  | 'ready'
  | 'running'
  | 'waiting_manual'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';
```

Step 상태:

```ts
type StepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'waiting_manual'
  | 'skipped'
  | 'failed'
  | 'cancelled';
```

## 9. Artifact 모델

모든 executor는 공통 artifact를 입력과 출력으로 사용한다.

```ts
type WorkflowArtifact = {
  id: string;
  kind: 'file' | 'image-set' | 'pdf-set' | 'report' | 'project';
  name: string;
  mimeType: string;
  size: number;
  blob?: Blob;
  localPath?: string;
  objectUrl?: string;
  sourceStepId?: string;
  metadata: Record<string, ScalarValue>;
  createdAt: number;
};
```

원칙:

1. 중간 결과도 artifact로 저장한다.
2. 자동 다운로드하지 않아도 대화 결과 카드에서 내려받을 수 있다.
3. 다음 executor는 이전 step의 artifact를 입력으로 받는다.
4. 브라우저 Blob, Electron path, 서버 임시 파일의 차이는 adapter에서 숨긴다.
5. object URL은 workflow 종료 또는 명시적 삭제 시 해제한다.

## 10. 공통 Executor

기존 기능 처리 로직을 UI에서 분리한다.

```ts
type ExecutorContext = {
  signal: AbortSignal;
  reportProgress: (progress: StepProgress) => void;
  artifacts: ArtifactRepository;
  environment: 'web' | 'electron';
};

type CapabilityExecutor = (
  input: ExecutorInput,
  context: ExecutorContext,
) => Promise<ExecutorResult>;
```

Executor는 다음을 하지 않는다.

- React state 직접 변경
- 임의 화면 이동
- 임의 다운로드 클릭
- 대화 메시지 직접 생성
- 검증되지 않은 모델 파라미터 사용

수동 UI는 executor 결과를 받아 기존 화면 상태로 표시하고, AI runner는 같은 결과를 대화 artifact로 표시한다.

## 11. Workflow Runner

Runner는 workflow를 실제로 수행한다.

주요 책임:

1. dependency 순서 계산
2. 실행 가능한 다음 step 선택
3. 입력 artifact 해석
4. capability 재검증
5. executor 호출
6. 진행 이벤트 발행
7. 결과 artifact 등록
8. 자동 다음 단계 실행
9. manual 또는 hybrid 단계에서 checkpoint 생성
10. 오류, 취소, 재시도 처리

실행 규칙:

- dependency가 완료되지 않은 step은 실행하지 않는다.
- 실패 또는 미지원 dependency에 의존하는 step은 `skipped`로 처리한다.
- 독립적인 자동 step은 계속 실행할 수 있다.
- manual 단계에 도달하면 workflow를 `waiting_manual`로 변경한다.
- 사용자가 수동 작업을 완료하면 checkpoint에서 재개한다.

## 12. Checkpoint와 Handoff

```ts
type WorkflowCheckpoint = {
  workflowId: string;
  waitingStepId: string;
  completedStepIds: string[];
  artifactIds: string[];
  remainingStepIds: string[];
  editorState?: SerializedEditorState;
};

type HandoffDescriptor = {
  targetTab: AppTab;
  targetMode?: string;
  actionLabel: string;
  instruction: string;
  prepare: HandoffPreparer;
  completionSignal: string;
};
```

Handoff UX 요구사항:

- 완료된 단계 표시
- 지금 필요한 직접 작업 한 가지 표시
- 구체적인 CTA 제공
- 파일과 기본 설정을 편집기에 적용
- 편집 화면에 `AI 작업 이어가기` 안내 표시
- 완료 후 `직접 계속 편집`과 `AI에게 나머지 작업 맡기기` 제공

## 13. 대화 모델

```ts
type ConversationMessage =
  | UserMessage
  | AssistantTextMessage
  | PlanningMessage
  | WorkflowProgressMessage
  | ManualHandoffMessage
  | ResultMessage
  | ErrorMessage;
```

대화창은 메시지를 계속 추가하는 것만이 아니라 진행 중인 workflow 메시지를 갱신할 수 있어야 한다.

진행 메시지 예:

```text
작업 진행 중 · 2/4

✓ 파일 확인
✓ 이미지 크기 변경
● 글자 영역 선택 대기
○ GIF 효과 적용
○ GIF 내보내기
```

결과 메시지에는 다음을 제공한다.

- 결과 설명
- 미리보기
- 파일명, 형식, 크기
- 다운로드
- 직접 편집하기
- 같은 설정으로 다시 실행
- 후속 자연어 요청

## 14. 대화형 홈 UI

기존 홈의 브랜드와 기능 접근성을 유지하면서 중앙을 대화형 workspace로 확장한다.

### 유지할 요소

- 좌측 네비게이션
- 기존 기능 바로가기
- GANI FLOW 로고와 제품 정체성
- 파일 첨부
- New 작업

### 새 요소

- 대화 전: 중앙 로고, 자연어 입력창, 추천 명령과 하단 기능 바로가기
- 대화 시작 후: 기능 바로가기를 숨기고 대화 타임라인과 하단 composer에 집중
- 확장형 좌측 사이드바의 직접 작업 메뉴, 새 대화, 최근 대화 목록
- 스크롤 가능한 대화 타임라인
- 하단 고정 composer
- 첨부 파일 chip
- 작업 계획 message
- 단계별 progress message
- manual handoff card
- 결과 artifact card
- 취소, 재시도, 직접 편집, AI 재개 action

기존 기능 바로가기는 `직접 작업` 영역으로 명확하게 남긴다. AI가 없어도 모든 기존 기능으로 들어갈 수 있어야 한다.

첫 자동 단계의 필수 파일 수와 형식은 서버와 클라이언트에서 실행 전에 다시 검사한다. 입력이 부족하면 workflow 카드를 만들지 않고 대화창에서 파일 첨부를 요청한다.

## 15. Planner API

현재 `/assistant/plan`을 호환 유지하면서 새 대화 endpoint를 추가한다.

```text
POST /assistant/turn
```

요청 예:

```ts
type AssistantTurnRequest = {
  conversationId: string;
  messages: CompactConversationMessage[];
  attachments: FileMetadata[];
  currentWorkflow?: CompactWorkflowContext;
  capabilityCatalogVersion: number;
};
```

응답 예:

```ts
type AssistantTurnResponse = {
  assistantMessage: string;
  plan?: ProposedWorkflowPlan;
  clarification?: ClarificationRequest;
  unsupported?: UnsupportedRequest[];
};
```

서버 처리 순서:

1. 요청 크기와 메시지 수 제한
2. Capability Registry 요약 생성
3. NIM에 대화 context, 파일 메타데이터, 기능 목록 전달
4. 구조화된 JSON 응답 파싱
5. capability와 parameter 재검증
6. dependency와 입력 호환성 검사
7. 안전한 plan만 클라이언트에 반환

LLM은 executor를 직접 호출하지 않는다.

## 16. 작업 이벤트

```ts
type WorkflowEvent =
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
```

초기 구현은 root-level React store와 event emitter를 사용할 수 있다. 기능 화면이 바뀌어도 runner가 unmount되지 않도록 `App` 최상위에 provider를 둔다.

## 17. 브라우저와 Electron 실행 전략

### 1차 백그라운드 정의

앱 화면이 열려 있는 동안 사용자가 다른 기능 화면으로 이동해도 workflow가 계속 실행되는 것을 의미한다.

### 브라우저를 닫아도 실행되는 작업

후속 단계로 분리한다. 이를 위해서는 다음이 추가로 필요하다.

- 서버 job queue
- 업로드 임시 저장소
- artifact 만료 정책
- job 상태 endpoint 또는 SSE
- 사용자별 job 식별
- 재접속 복구
- 배포 환경의 파일 크기와 실행 시간 제한 대응

### Electron

Electron은 local path artifact를 사용할 수 있지만 브라우저 Blob과 같은 capability 의미를 유지한다. renderer가 직접 path를 추측하지 않고 preload IPC adapter를 사용한다.

## 18. 초기 Capability Matrix

| Capability | 1차 모드 | 비고 |
|---|---|---|
| `pdf.merge` | automatic | executor 분리 필요 |
| `pdf.split` | automatic | executor 분리 필요 |
| `pdf.outline` | automatic | 서버/Electron adapter 필요 |
| `pdf.compare` | automatic | 결과는 report artifact |
| `print.preflight.review` | hybrid | 프로필이 없어도 제한된 로컬 기본 검수를 실행한다. TXT·PDF·PPTX 기준 자료가 있으면 로컬 규칙을 추가하며, 사용자가 AI 전체 문서 검수를 선택하면 로컬에서 만든 압축 PDF와 텍스트·좌표 evidence 패키지를 provider adapter로 전달한다. |
| `file.inspect` | manual | 뷰어 handoff |
| `image.resize` | automatic | 기존 image client 재사용 |
| `image.stitch` | automatic | 이전 이미지 artifact 연결 |
| `image.split` | automatic/hybrid | AI/고정 자동, 수동 cut은 hybrid |
| `html.collect` | automatic/hybrid | HTML 또는 URL 정보 필요 |
| `video.toGif` | automatic/hybrid | 긴 영상은 구간 선택 필요 |
| `gif.create` | hybrid | 영역·레이어 선택이 필요할 수 있음 |

## 19. 신규 기능 추가 절차

앞으로 기능을 추가할 때 다음 순서를 따른다.

1. 수동 사용 흐름과 결과물을 정의한다.
2. 핵심 처리 로직을 UI와 분리된 executor로 만든다.
3. 입력과 출력 artifact 타입을 정한다.
4. Capability Registry descriptor를 추가한다.
5. 실행 모드를 정한다.
6. automatic이면 executor를 연결한다.
7. manual 또는 hybrid이면 handoff와 completion signal을 구현한다.
8. 자연어 예시와 parameter alias를 추가한다.
9. 진행 문구와 오류 코드를 추가한다.
10. 수동 화면, AI 자동 실행, handoff, 재개 테스트를 작성한다.
11. 이 문서의 matrix를 갱신한다.

## 20. 권장 코드 구조

```text
src/features/assistant/
  api/
    assistantClient.ts
  capabilities/
    capabilityRegistry.ts
    capabilityTypes.ts
    pdfCapabilities.ts
    imageCapabilities.ts
    gifCapabilities.ts
  conversation/
    conversationTypes.ts
    assistantReducer.ts
    AssistantWorkspace.tsx
  workflow/
    workflowTypes.ts
    workflowReducer.ts
    workflowRunner.ts
    workflowEvents.ts
    artifactRepository.ts
    dependencyResolver.ts
  handoff/
    handoffTypes.ts
    handoffRegistry.ts
    resumeWorkflow.ts
  components/
    ChatTimeline.tsx
    ChatComposer.tsx
    WorkflowProgressCard.tsx
    ManualHandoffCard.tsx
    ResultArtifactCard.tsx

src/features/executors/
  pdfMergeExecutor.ts
  pdfSplitExecutor.ts
  outlineExecutor.ts
  compareExecutor.ts
  imageExecutor.ts
  videoGifExecutor.ts
  gifExecutor.ts

lib/
  nimWorkPlanner.cjs
  assistantTurn.cjs
  assistantValidation.cjs
```

## 21. 단계별 구현 계획

각 단계는 새 서브에이전트에게 맡기고 메인 에이전트가 한 번 검토한 후 다음 단계로 진행한다. 서브에이전트 사용은 사용자가 명시적으로 승인했을 때만 수행한다.

### 단계 0: 기준선 고정과 영향 범위 점검

목표:

- 현재 dirty worktree와 실행 서버 상태 기록
- 기존 홈, PDF, 이미지, GIF 기능의 검증 명령 확인
- 변경 대상과 비대상 파일 확정

산출물:

- 현재 상태 보고
- capability inventory
- 단계별 파일 소유권 표

완료 기준:

- 기존 변경을 덮지 않고 단계별 수정 경계가 확정됨

서브에이전트 지시 핵심:

> 읽기 전용으로 현재 executor 위치와 UI 결합 지점을 조사하고 수정하지 말 것. 필요한 파일만 읽고 capability inventory와 충돌 위험을 간결하게 보고할 것.

### 단계 1: PDF 공통 Executor 분리

목표:

- PDF 병합과 분리 로직을 `App.tsx`에서 분리
- 수동 UI가 새 executor를 사용하도록 변경

산출물:

- `pdfMergeExecutor.ts`
- `pdfSplitExecutor.ts`
- executor 단위 테스트
- 수동 UI adapter

완료 기준:

- 기존 PDF 병합·분리 결과가 동일함
- executor가 Blob artifact를 반환함
- 자동 다운로드가 executor 내부에 없음

### 단계 2: Capability Registry와 공통 타입

목표:

- capability, workflow, artifact, handoff 타입 구현
- 초기 capability descriptor 등록

산출물:

- registry
- schema validator
- capability lookup 테스트
- 미등록 capability 차단 테스트

완료 기준:

- AI와 수동 UI가 사용할 단일 기능 목록이 존재함
- 기능 지원 여부를 LLM이 아닌 registry가 결정함

### 단계 3: Artifact Repository와 Workflow Runner

목표:

- 다단계 자동 실행
- 중간 결과 연결
- 진행, 취소, 실패, skip 처리

산출물:

- artifact repository
- dependency resolver
- workflow runner
- event model
- reducer와 단위 테스트

대표 통과 시나리오:

- 이미지 resize 결과가 stitch 입력으로 전달됨
- PDF merge 결과가 다음 PDF step 입력으로 사용됨
- 실패 dependency의 후속 step이 skip됨
- 독립 step은 계속 실행됨

### 단계 4: 이미지 Capability Pack

목표:

- resize, stitch, split을 공통 runner와 연결
- web ZIP 결과를 다음 단계에서 사용할 개별 artifact로 변환

산출물:

- image executor adapter
- parameter normalizer
- 결과 unzip/artifact 변환
- 대표 다단계 E2E 테스트

완료 기준:

- `이미지 2개를 860px로 맞추고 세로로 이어 붙여줘`가 화면 이동 없이 최종 파일을 반환함

### 단계 5: 대화형 홈 UI

목표:

- 현재 홈을 대화 타임라인 중심으로 확장
- 기존 기능 바로가기와 좌측 메뉴 유지

산출물:

- chat timeline
- composer
- progress card
- result card
- 오류와 재시도 UI

완료 기준:

- 사용자가 직접 기능 메뉴와 AI 대화 중 선택할 수 있음
- workflow 진행 상태가 한 대화 메시지에서 갱신됨
- 결과 다운로드와 직접 편집 CTA가 있음

### 단계 6: 대화 Planner와 Capability 검증

목표:

- `/assistant/turn` 구현
- 대화 context, clarification, unsupported 응답 지원

산출물:

- server turn handler
- strict response validator
- capability catalog prompt adapter
- 로컬 fallback 정책

완료 기준:

- 미지원 기능을 존재한다고 답하지 않음
- 명확한 요청은 자동 계획으로 반환
- 정보 부족 요청은 한 가지 질문을 반환
- 원본 파일 내용은 LLM으로 보내지 않음

### 단계 7: Manual Handoff와 AI 재개

목표:

- 자동 작업 중 수동 편집 단계로 이동
- 편집 완료 후 checkpoint에서 재개

산출물:

- handoff registry
- editor preparation adapters
- manual completion signal
- resume action
- handoff card

대표 통과 시나리오:

- 이미지 전처리 자동 완료
- GIF 영역 선택에서 대기
- 편집기에 파일과 preset 전달
- 영역 선택 후 AI가 GIF 내보내기 재개

현재 구현 메모 (2026-07-20):

- 공통 runner는 checkpoint와 수동 결과 artifact를 받아 완료된 step을 재실행하지 않고 후속 pending step만 재개한다.
- `image.split`은 준비 artifact와 설정을 이미지 편집기에 전달하고, 메모리 결과를 waiting step 출력으로 연결해 후속 workflow를 재개한다.
- 완료 callback이 아직 없는 `file.inspect`, GIF 계열 도구는 대상 화면까지만 이동하며 자동 완료로 표시하지 않는다.

### 단계 8: 추가 Capability Pack

순서:

1. 인쇄용 변환
2. PDF 비교
3. HTML 수집
4. 영상 → GIF
5. GIF layer/region workflow
6. 뷰어 manual handoff

각 capability는 executor, registry, progress, handoff 또는 unsupported 처리와 테스트를 함께 추가한다.

현재 구현 메모 (2026-07-20):

- `pdf.outline`은 `/process-outline` 결과를 다운로드 없이 PDF Blob artifact로 변환하고 원본·인쇄·Illustrator 호환 metadata를 보존한다.
- `pdf.compare`는 비동기 서버 job을 timeout·취소·progress polling하고 JSON report artifact를 반환하며, 두 executor는 기본 catalog에 등록되었다.
- hybrid runner는 capability별 안전한 handoff 판정 결과가 true이거나 executor가 없을 때만 수동 대기하며, 자동 조건이 충분하면 공통 executor를 실행한다.
- `image.split`의 fixed/flow/ai-flow, HTML 파일·원문 수집, 유효 구간이 지정된 `video.toGif`는 in-memory artifact를 반환하고, manual split·입력 부족·`gif.create`는 handoff한다.
- Electron workflow도 저장 대화상자 없이 web backend를 사용하며, HTML ZIP은 개별 이미지와 manifest report로 분해되고 영상 GIF는 signature를 검증한다.
- `gif.create`와 구간이 부족한 `video.toGif`는 대기 artifact와 정규화된 출력·프리셋·효과 설정을 GIF 편집기에 미리 적재하고, `file.inspect`는 뷰어에 대기 파일을 즉시 연다. 완료 callback이 없으므로 이 단계들은 편집기를 열어도 `waiting_manual`을 유지한다.

### 단계 9: 기록, 복구, 장기 작업

목표:

- 최근 대화와 workflow 기록
- 실패 step 재시도
- 새로고침 복구 가능한 metadata 저장
- 필요하면 서버 job queue 설계

1차에서는 대용량 Blob을 무제한 IndexedDB에 저장하지 않는다. 용량 제한과 만료 정책을 먼저 정의한다.

1차 구현 정책:

- 브라우저 `localStorage`에 최근 대화를 최대 20개, 30일 동안 보관하며 전체 직렬화 크기는 약 2MB를 넘기지 않는다.
- 대화와 workflow 진행 metadata만 저장한다. Blob, object URL, local path, API key와 파일 내용은 저장하지 않으며 artifact는 이름, MIME, 크기와 안전한 metadata만 복구한다.
- 새로고침 당시 planning 요청은 중단 안내로 바꾸고, 실행 중 workflow는 완료 단계 유무에 따라 `failed` 또는 `partial`로 정규화하며 실행 중 step은 retryable `workflow.interrupted` 오류로 표시한다.
- 같은 런타임의 artifact repository가 남아 있을 때만 실패·취소·건너뜀 step을 `pending`으로 되돌려 완료 step과 artifact를 보존한 채 재시도한다.
- 저장소에서 복구한 기록은 실행 파일이 없음을 명시하고, 재시도나 handoff 실행 버튼 대신 원본 재첨부 후 새 요청을 안내한다. 수동 대기 metadata와 완료·남은 단계 표시는 유지한다.
- 저장 실패나 quota 초과는 기록만 생략하며 기존 수동 기능과 AI 작업 실행을 막지 않는다.

### 단계 10: 통합 QA

검증 범위:

- 기존 수동 기능 회귀
- 대화 자동 실행
- 다단계 artifact 전달
- partial/unsupported 응답
- manual handoff와 resume
- 취소와 재시도
- API 키 비노출
- TypeScript, build, backend verification
- 실제 한국어 명령 시나리오

## 22. 메인 에이전트 검수 게이트

각 단계에서 메인 에이전트는 한 번만 다음을 확인한다.

1. 요청 범위 밖 파일을 수정하지 않았는가
2. 사용자 기존 변경을 보존했는가
3. 수동 기능이 유지되는가
4. executor와 UI가 중복 구현되지 않았는가
5. capability가 registry에 등록되었는가
6. 자동, manual, unsupported 경계가 정확한가
7. 테스트가 완료 기준을 증명하는가
8. 다음 단계가 시작 가능한가

문제가 있으면 동일 에이전트에게 구체적인 수정 한 번만 요청하거나 메인 에이전트가 작은 수정을 수행한다. 무한 검사 루프를 만들지 않는다.

## 23. 서브에이전트 공통 지시 템플릿

```text
저장소: <absolute path>
현재 단계: <단계명>

최근 결정:
- 직접 작업 UI는 유지한다.
- AI와 수동 UI는 같은 executor를 사용한다.
- Capability Registry가 실제 지원 여부를 결정한다.

이번 단계 범위:
- <수정할 파일과 기능>

수정 금지:
- <관련 없는 파일>
- 기존 사용자 변경 덮어쓰기
- API 키 또는 .env 출력

완료 조건:
- <구체적인 동작>
- <검증 명령>

보고 형식:
- 변경 파일
- 검증 결과
- 남은 위험
- 8줄 이내
```

전체 대화나 전체 기획 문서를 매번 전달하지 않는다. 해당 단계에 필요한 문서 절과 최근 결정만 전달한다.

## 24. 대표 인수 테스트

### 자동 연결

> 이미지 2개를 860px로 맞춘 뒤 세로로 이어 붙여줘.

기대 결과:

- resize와 stitch 두 단계 표시
- 두 단계 자동 실행
- 최종 이미지 결과 카드
- 중간 resize 파일은 자동 다운로드하지 않음

### PDF 직접 작업 보존

기대 결과:

- 사용자는 AI 없이 PDF 병합 메뉴에 직접 진입 가능
- 기존 순서 변경과 이름 설정 사용 가능
- 같은 executor 결과를 사용

### Manual Handoff

> 이 이미지의 글자를 번쩍이게 해서 GIF로 만들어줘.

기대 결과:

- 영역 선택 필요 안내
- GIF 편집기 CTA
- 파일과 preset 전달
- 영역 선택 후 AI 재개

### 완전 미지원

> 결과를 이메일로 보내줘.

기대 결과:

- 이메일 기능 미지원 안내
- 존재하지 않는 화면으로 이동하지 않음
- 이전에 완료된 artifact가 있다면 다운로드 제공

### 부분 실패

기대 결과:

- 실패 step과 이유 표시
- 이전 완료 artifact 유지
- 의존 후속 step skip
- 독립 step 처리 가능
- 실패 단계 재시도 제공

## 25. Definition of Done

대화형 자동 작업 시스템의 1차 완료 조건:

1. 기존 수동 PDF와 이미지 기능이 유지된다.
2. 대화창에서 PDF 병합·분리와 이미지 resize·stitch·split을 자동 실행한다.
3. 중간 artifact가 다음 단계로 전달된다.
4. 진행 상태가 대화창에서 단계별로 보인다.
5. 결과 파일을 대화창에서 미리보고 다운로드할 수 있다.
6. 미지원 기능을 정확하게 안내한다.
7. manual 단계에서 완료 지점과 다음 행동을 안내한다.
8. 편집기로 파일과 설정을 넘길 수 있다.
9. 수동 작업 후 workflow를 재개할 수 있다.
10. 새 기능이 descriptor 등록만으로 같은 구조에 추가될 수 있다.
11. API 키와 원본 파일이 불필요하게 LLM에 노출되지 않는다.
12. 타입 검사, 빌드, 주요 시나리오 테스트가 통과한다.

## 26. 권장 기본 정책

- 안전하고 완전히 지원되는 작업은 별도 확인 없이 실행한다.
- 정보가 부족하면 한 번에 한 가지 질문만 한다.
- 미지원 단계가 독립적이면 가능한 단계는 실행하고 미지원 항목을 안내한다.
- 미지원 단계가 후속 결과에 필요하면 자동 실행을 멈춘다.
- 결과는 자동 다운로드하지 않고 대화 결과 카드에 제공한다.
- 직접 작업 화면은 항상 접근 가능하게 유지한다.
- AI 서버 오류가 수동 기능을 막지 않게 한다.
- 1차 백그라운드는 앱이 열려 있는 동안의 실행으로 한정한다.

## 27. 최종 판단

이 작업은 단순 채팅 UI 추가가 아니다. 기존 기능의 처리 로직을 공통 executor로 재구성하고, 실제 기능 목록, artifact 연결, workflow runner, 수동 handoff, AI 재개를 하나의 시스템으로 만드는 작업이다.

가장 안전한 진행 순서는 PDF executor 분리부터 시작해 Capability Registry와 Runner를 완성한 뒤 대화 UI를 연결하는 것이다. UI부터 먼저 만들면 다시 현재와 같이 계획은 보이지만 실제 작업이 이어지지 않는 구조가 반복될 가능성이 높다.

## 28. 2026-08-16 웹 연결 보강 반영

이번 보강은 Electron 실행 경로를 완료 기준에서 제외하고 브라우저와 서버 경로를 기준으로 수행했다.

- workflow 단계의 `dependsOn`과 artifact 전달을 보존하고, 이전 결과를 다음 대화 명령의 입력으로 재사용한다.
- 이미지 자르기, HTML 이미지 수집, GIF 영역 선택, 파일 검수는 수동 편집 화면으로 handoff한 뒤 완료 콜백으로 기존 workflow를 재개한다.
- partial 결과는 실제 실패 또는 취소된 단계가 있을 때만 재시도를 노출하고, 완료·대기·건너뜀 상태를 구분한다.
- PDF 병합·분리·인쇄 변환은 입력 헤더, 파일 크기, 페이지 수 제한을 공통 검증한다.
- 웹 서버는 허용 Origin, 요청 속도 제한, 로컬 파일 URL 차단, HTML 원격 리소스 재검증을 적용한다.
- GIF 편집기는 모드 전환 상태, 내보내기 취소, 마지막 프레임, 반복 횟수, fallback 경고를 일관되게 처리한다.
- CI 배포 전에 TypeScript 검사, 전체 verify 스크립트, 프로덕션 빌드를 실행한다.
- 기존 직접 작업 메뉴와 수동 편집 화면은 AI 서버 상태와 무관하게 유지한다.

## 29. 제작검수 로컬 언어 검수 범위

- `print.preflight.review`의 로컬 모드는 숫자·단위·전화번호·비교 기준과 명확한 기본 표기 패턴만 결정론적으로 검사한다.
- 범용 한국어 맞춤법·띄어쓰기 판정을 수행했다고 표시하지 않는다.
- AI 전체 문서 모드는 원본을 직접 보내지 않고 브라우저가 만든 42 MiB 이하 검수 패키지를 `codex_bridge` 또는 `openai` provider에 전달한다.
- AI 제안은 별도 검증된 AI 결과로만 반환하고, 로컬 결과와 섞어 AI 결과인 것처럼 표시하지 않는다.
