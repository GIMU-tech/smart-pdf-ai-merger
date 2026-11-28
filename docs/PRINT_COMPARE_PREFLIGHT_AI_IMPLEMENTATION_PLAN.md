# 인쇄물 비교 및 제작 검수 AI 통합 구현 기획서

## 1. 문서 목적

이 문서는 GANI FLOW에 다음 두 기능을 안정적으로 구현하기 위한 작업 기준이다.

1. 기존 PDF 비교 엔진의 결과를 AI가 재분류하고 설명하는 `AI 판정 보강`
2. 신규 인쇄물에 필수 정보, 금지 문구, 오타, 띄어쓰기, 값 불일치가 있는지 검사하는 `인쇄물 제작 검수`

구현자는 이 문서와 `docs/AI_CONVERSATIONAL_WORKFLOW_MASTER_PLAN.md`를 함께 기준으로 사용한다. 두 문서가 충돌하면 제품 불변 원칙과 Capability Registry 규칙을 우선한다.

## 2. 최종 결정

### 2.1 기존 비교 엔진은 폐기하지 않는다

`workers/compare.worker.cjs`가 생성하는 텍스트, OCR, 도형, 픽셀, 좌표 기반 결과를 비교의 사실 근거로 유지한다. AI는 이 결과를 보강하지만 원본 결과를 직접 삭제하거나 덮어쓰지 않는다.

### 2.2 제작 검수는 별도 엔진으로 만든다

두 PDF의 차이를 찾는 비교 엔진과 한 PDF가 제작 기준을 충족하는지 판단하는 검수 엔진은 목적과 판정 기준이 다르다. 두 엔진은 증거 모델과 AI Provider Adapter만 공유한다.

### 2.3 AI 공급자는 교체 가능해야 한다

초기 구현 시 GPT, Claude, Gemini 중 하나를 선택할 수 있지만 엔진과 UI에 특정 공급자 API 형식을 직접 넣지 않는다. NVIDIA NIM 작업 플래너도 기존 역할을 유지하며 문서 검수 API와 분리한다.

### 2.4 AI는 근거 ID만 참조한다

AI가 PDF 좌표, 원문, 변경 영역을 새로 만들게 하지 않는다. 엔진이 만든 `evidenceId`, `diffId`, `reviewItemId`만 AI 응답에서 참조할 수 있다. 존재하지 않는 ID가 포함된 판정은 거부한다.

## 3. 범위

### 포함

- 기존 PDF 비교 결과의 AI 기반 묶음, 중복 판정, 중요도 보강, 설명 생성
- 사용자가 검수 시 제공하는 필수 정보 기준표
- 필수 문구, 정확한 값, 숫자, 금지 문구, 일관성 검사
- 오타 및 띄어쓰기 의심 항목 제안
- PDF 위치 이동이 가능한 근거 중심 결과 카드
- GPT, Claude, Gemini 교체를 위한 서버 Provider Adapter
- AI 실패 시 결정론적 결과로 복귀하는 fallback
- capability, executor, artifact, 진행 이벤트, 테스트 등록

### 제외

- AI가 PDF를 자동 수정하는 기능
- AI가 검수 기준을 임의로 추가하는 기능
- AI가 만든 좌표를 PDF 위에 표시하는 기능
- 기존 수동 비교 화면 또는 뷰어 제거
- 특정 공급자의 네이티브 PDF 입력에만 의존하는 구조
- LLM이 파일 시스템이나 임의 코드를 직접 실행하는 구조

## 4. 현재 코드 기준

주요 기존 파일은 다음과 같다.

- 비교 엔진: `workers/compare.worker.cjs`
- 비교 UI: `src/features/compare/CompareTab.tsx`
- capability 타입: `src/features/assistant/core/capabilityTypes.ts`
- capability 등록: `src/features/assistant/capabilities/capabilityRegistry.ts`
- executor catalog: `src/features/assistant/workflow/executorCatalog.ts`
- PDF network executor: `src/features/assistant/executors/pdfNetworkExecutors.ts`
- 자연어 작업 플래너: `lib/nimWorkPlanner.cjs`
- 전체 AI 작업 체계: `docs/AI_CONVERSATIONAL_WORKFLOW_MASTER_PLAN.md`

현재 `pdf.compare` capability와 executor는 존재한다. 신규 제작 검수 capability는 아직 없으며, AI 판정 보강도 별도 계약으로 구현되어 있지 않다.

## 5. 전체 아키텍처

```text
PDF 또는 PDF 호환 입력
        |
        v
텍스트 추출 + OCR + 페이지 렌더링
        |
        v
결정론적 검사 계층
  |                     |
  |                     +-- 제작 검수 규칙 엔진
  +-- 기존 PDF 비교 엔진
        |
        v
정규화된 Evidence Bundle
        |
        v
서버 AI Review Provider
  |-- OpenAI Adapter
  |-- Anthropic Adapter
  |-- Gemini Adapter
  +-- NVIDIA Adapter (선택 사항)
        |
        v
응답 스키마 및 참조 ID 검증
        |
        v
정책 적용기
        |
        v
검수 카드 + PDF 위치 표시 + report artifact
```

## 6. 공통 증거 모델

AI 호출 전에 모든 근거를 공통 형식으로 변환한다.

```ts
type EvidenceKind =
  | 'native-text'
  | 'ocr-text'
  | 'numeric-value'
  | 'image-region'
  | 'shape-region'
  | 'pixel-region'
  | 'layout-region';

type ReviewEvidence = {
  id: string;
  kind: EvidenceKind;
  page: number;
  bbox?: { x: number; y: number; width: number; height: number };
  text?: string;
  normalizedText?: string;
  confidence?: number;
  sourceDiffIds: string[];
  cropRef?: string;
};
```

규칙:

- `bbox`는 추출기 또는 비교 엔진만 생성한다.
- AI에는 필요한 페이지의 텍스트와 작은 근거 crop만 전달한다.
- 전체 원본 파일 전송은 기본값으로 사용하지 않는다.
- 네이티브 텍스트와 OCR 텍스트가 중복되면 하나의 evidence로 정규화한다.
- 숫자는 원문과 정규화 값을 모두 보존한다.
- OCR 신뢰도가 낮은 근거는 명시적으로 표시한다.

## 7. PDF 비교 AI 판정 보강

### 7.1 capability 정책

기존 `pdf.compare`를 유지하고 version을 올린다. AI 보강은 별도 사용자 기능이 아니라 비교 기능의 실행 옵션으로 취급한다.

추가 파라미터 예시:

```ts
{
  aiReviewEnabled: boolean;
  aiReviewPolicy: 'false-positive-first' | 'balanced';
}
```

기본 비교는 AI 설정이 없어도 동작해야 한다. AI가 활성화되어도 결정론적 비교가 먼저 완료되어야 한다.

### 7.2 처리 순서

1. 기존 비교 엔진이 `diffs`, `reviewItems`, `pageSummary`를 생성한다.
2. 각 원시 diff와 review item에 안정적인 ID를 부여한다.
3. 페이지별 또는 가까운 영역별로 evidence bundle을 만든다.
4. AI가 꺼져 있으면 기존 결과를 즉시 반환한다.
5. AI가 켜져 있으면 서버 adapter에 evidence bundle을 전달한다.
6. AI 응답의 JSON 구조와 참조 ID를 검증한다.
7. 정책 적용기가 최종 표시용 `resolvedReviewItems`를 계산한다.
8. 원본 `diffs`와 `reviewItems`는 그대로 보존한다.
9. AI timeout, 과금 제한, 스키마 오류 시 기존 결과와 경고만 반환한다.

### 7.3 AI 판정 계약

```ts
type CompareAiDecision = {
  id: string;
  action: 'keep' | 'merge' | 'suppress' | 'escalate';
  relatedDiffIds: string[];
  relatedReviewItemIds: string[];
  evidenceIds: string[];
  severity: 'critical' | 'high' | 'medium' | 'low';
  category:
    | 'number'
    | 'identifier'
    | 'warning'
    | 'copy'
    | 'image'
    | 'layout'
    | 'ocr-noise';
  title: string;
  description: string;
  confidence: number;
  requiresHumanReview: boolean;
};

type CompareAiReview = {
  schemaVersion: 1;
  decisions: CompareAiDecision[];
};
```

### 7.4 강제 정책

- 숫자, 금액, 모델명, SKU, 규격 변경은 AI가 완전히 숨길 수 없다.
- 해당 변경을 AI가 OCR 잡음으로 판단해도 `확인 필요`로 남긴다.
- `suppress`는 low 또는 일부 medium 시각 후보에만 허용한다.
- confidence가 기준값보다 낮으면 `keep + requiresHumanReview`로 변환한다.
- `merge`는 참조된 기존 영역들의 합집합만 대표 영역으로 사용할 수 있다.
- AI 설명과 원본 근거를 함께 저장해 판정 경로를 추적할 수 있어야 한다.

### 7.5 결과 구조

```ts
type CompareReportV2 = {
  schemaVersion: 2;
  diffs: RawDiff[];
  reviewItems: ReviewItem[];
  pageSummary: PageSummary;
  aiReview?: {
    status: 'completed' | 'skipped' | 'failed';
    provider?: string;
    model?: string;
    decisions: CompareAiDecision[];
    warning?: string;
  };
  resolvedReviewItems: ReviewItem[];
};
```

## 8. 인쇄물 제작 검수

### 8.1 신규 capability

```text
capabilityId: print.preflight.review
표시명: 인쇄물 제작 검수
실행 방식: hybrid
입력: PDF 또는 PDF 호환 AI 1개
출력: report artifact
targetTab: 신규 제작 검수 화면
```

직접 화면에서 로컬/AI 방식과 비교 자료를 선택할 수 있으므로 hybrid로 등록한다. 검수 기준이 없어도 기본 맞춤법·띄어쓰기·오타 패턴 검수는 자동 실행한다. 기준 자료가 있으면 정확한 값과 필수·금지 문구 대조 규칙을 추가한다.

AI 정밀 검수는 명시적으로 선택한 경우에만 최대 4개 PDF 페이지 JPEG와 OCR 텍스트를 provider adapter로 전달한다. 멀티모달 제공자의 다중 이미지 불안정을 피하기 위해 페이지별 단일 이미지 요청으로 실행하고 성공한 결과를 병합한다. 원본 PDF 바이너리는 전송하지 않으며, AI 응답은 evidence ID와 페이지를 검증한 뒤 확정 오류가 아닌 검토 제안으로 병합한다. 일부 또는 전체 AI 요청이 실패해도 로컬 결과를 그대로 유지한다.

### 8.2 검수 프로필

```ts
type InspectionRuleType =
  | 'requiredText'
  | 'exactValue'
  | 'number'
  | 'forbiddenText'
  | 'consistency'
  | 'spellingSpacing'
  | 'semantic';

type InspectionRule = {
  id: string;
  label: string;
  type: InspectionRuleType;
  expected?: string;
  aliases?: string[];
  ignoredTerms?: string[];
  severity: 'critical' | 'high' | 'medium' | 'low';
  pageScope?: number[];
  matchMode?: 'exact' | 'normalized' | 'contains';
};

type InspectionProfile = {
  schemaVersion: 1;
  id: string;
  name: string;
  rules: InspectionRule[];
};
```

초기 구현에서는 `profileJson` 문자열 파라미터로 전달할 수 있다. 저장, 공유, 버전 관리까지 구현할 때는 `inspection-profile` artifact로 확장한다.

사용자가 입력하지 않은 기준을 AI가 필수 항목으로 추가하면 안 된다. AI가 문맥상 위험을 발견한 경우에는 기존 규칙의 실패가 아니라 별도 `확인 필요` 제안으로만 표시한다.

### 8.3 결정론적 검사

다음 항목은 AI보다 먼저 규칙 엔진으로 검사한다.

- 필수 문구 존재 여부
- 모델명, 제품명, SKU의 정확한 값
- 금액, 수량, 규격, 단위
- 금지 문구 포함 여부
- 동일 정보가 페이지마다 다르게 표기됐는지
- 숫자 구분자, 통화 기호, 단위 정규화 결과

### 8.4 AI 검사

AI는 다음 항목을 보조한다.

- 의미가 유사하지만 표현이 다른 필수 문구 판정
- 제목, 부제목, 본문 간 의미 충돌
- 오타와 띄어쓰기 의심
- 경고문구 의미 훼손 여부
- 문맥상 누락 가능성 제안

오타와 띄어쓰기는 자동 수정하지 않는다. 브랜드명, 모델명, 고유명사, 의도된 마케팅 문구는 `ignoredTerms` 사전으로 제외한다.

### 8.5 제작 검수 결과 계약

```ts
type PreflightFinding = {
  id: string;
  ruleId?: string;
  source: 'rule-engine' | 'ai';
  status: 'pass' | 'fail' | 'review';
  severity: 'critical' | 'high' | 'medium' | 'low';
  page: number;
  evidenceIds: string[];
  foundText?: string;
  expectedText?: string;
  description: string;
  suggestedFix?: string;
  confidence: number;
};

type PreflightReport = {
  schemaVersion: 1;
  profileId: string;
  findings: PreflightFinding[];
  summary: {
    pass: number;
    fail: number;
    review: number;
  };
  aiReviewStatus: 'completed' | 'skipped' | 'failed';
};
```

## 9. AI Provider Adapter

### 9.1 인터페이스

```ts
type ReviewProviderId = 'openai' | 'anthropic' | 'gemini' | 'nvidia';

interface AiReviewProvider {
  reviewComparison(input: CompareReviewRequest): Promise<CompareAiReview>;
  reviewPreflight(input: PreflightReviewRequest): Promise<PreflightAiReview>;
}
```

Provider adapter가 담당할 범위:

- 인증
- 공급자별 endpoint와 요청 body 변환
- 텍스트와 이미지 입력 전송 방식
- 구조화 출력 요청 방식
- 응답 본문 추출
- 공급자별 오류를 공통 오류 코드로 변환

Provider adapter가 담당하지 않을 범위:

- PDF 비교 로직
- 검수 규칙 실행
- severity 정책 결정
- UI용 결과 카드 생성
- 파일 시스템 실행

### 9.2 서버 환경변수

```env
AI_REVIEW_PROVIDER=openai
AI_COMPARE_MODEL=gpt-5.6-sol
AI_PREFLIGHT_MODEL=gpt-5.6-sol
AI_COMPARE_REASONING_EFFORT=medium
AI_PREFLIGHT_REASONING_EFFORT=medium

OPENAI_API_KEY=
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
NVIDIA_NIM_API_KEY=

AI_REVIEW_TIMEOUT_MS=60000
AI_REVIEW_MAX_RETRIES=1
```

키는 서버 환경변수 또는 배포 Secret에만 둔다. 클라이언트 요청, 로그, report artifact, Git 저장소에 키를 포함하지 않는다.

### 9.3 공급자 중립 전송 원칙

- 기본 입력은 추출 텍스트, 근거 메타데이터, 필요한 crop 이미지다.
- 특정 공급자의 네이티브 PDF 기능은 최적화 옵션으로만 사용한다.
- 어떤 공급자를 사용해도 내부 응답 스키마는 동일해야 한다.
- prompt와 schema에 버전을 부여한다.
- 같은 evidence bundle은 hash를 사용해 캐시할 수 있게 한다.

## 10. UI/UX

### 10.1 PDF 비교 화면

- 비교 실행 설정에 `AI 판정 보강` 토글 추가
- 기본값은 배포 정책에서 정하되 AI 미설정 시 비활성 안내
- 카드에 `기본 엔진`, `AI 보강`, `확인 필요` 출처 배지 표시
- AI가 묶은 카드에서 원본 diff 목록 펼치기
- `AI 판단 제외하고 보기` 제공
- AI 오류가 나도 기존 비교 결과와 위치 이동 기능 유지
- AI가 억제한 후보 수와 억제 사유 표시

### 10.2 제작 검수 화면

- PDF 업로드
- 검수 기준표 입력 및 수정
- 기존 프로필 불러오기와 새 이름으로 저장
- 필수정보, 금지문구, 맞춤법, 의미 검수 실행 옵션
- `실패`, `확인 필요`, `통과` 필터
- 결과 카드 클릭 시 PDF 근거 위치로 이동
- 원문, 기대값, 수정 제안, 근거 페이지 표시
- report artifact 다운로드

### 10.3 직접 작업 handoff

검수 기준이 없으면 다음 정보로 handoff한다.

- 완료 단계: 파일 분석 준비
- 사용자 행동: 필수정보 기준표 작성
- `targetTab`: 제작 검수 탭
- action label: `필수정보 기준 입력하기`
- 완료 조건: 최소 한 개 이상의 활성 규칙 존재
- checkpoint: 업로드 artifact와 입력된 설정 보존

## 11. 오류 코드와 fallback

권장 공통 오류 코드:

```text
ai_review.not_configured
ai_review.timeout
ai_review.rate_limited
ai_review.upstream_error
ai_review.invalid_response
ai_review.invalid_reference
ai_review.payload_too_large
preflight.profile_required
preflight.profile_invalid
preflight.text_extraction_failed
preflight.ocr_unavailable
```

처리 규칙:

- AI가 실패해도 결정론적 비교 또는 규칙 검사 결과는 반환한다.
- AI 실패를 전체 job 실패로 처리하지 않고 `job.partial`로 처리할 수 있다.
- 추출 자체가 실패하면 해당 페이지만 `확인 필요`로 남긴다.
- 재시도는 자동 1회만 허용한다.
- 취소 신호가 오면 AI 요청과 후속 정책 적용을 중단한다.

## 12. 구현 대상 파일 제안

신규 파일명은 구현 시 저장소 패턴에 맞춰 조정할 수 있다.

```text
lib/aiReview/
  providerTypes.cjs
  providerFactory.cjs
  responseValidation.cjs
  evidencePayload.cjs
  adapters/
    openaiReviewProvider.cjs
    anthropicReviewProvider.cjs
    geminiReviewProvider.cjs
    nvidiaReviewProvider.cjs

src/features/assistant/executors/
  printPreflightExecutor.ts

src/features/preflight/
  PreflightTab.tsx
  preflightTypes.ts
  inspectionProfile.ts
  deterministicRules.ts
  evidenceModel.ts
  resultPolicy.ts
```

기존 수정 예상 파일:

- `workers/compare.worker.cjs`
- `src/features/compare/CompareTab.tsx`
- `src/features/assistant/core/capabilityTypes.ts`
- `src/features/assistant/capabilities/capabilityRegistry.ts`
- `src/features/assistant/workflow/executorCatalog.ts`
- `src/features/assistant/executors/pdfNetworkExecutors.ts`
- `server.cjs`
- `.env.example`
- `docs/AI_CONVERSATIONAL_WORKFLOW_MASTER_PLAN.md`

## 13. 단계별 구현 계획

### 단계 0. 기준 데이터 고정

작업:

- 실제 동일 PDF, 숫자 변경, 모델명 변경, 경고문구 변경, 블록 이동, OCR 잡음 샘플 준비
- 사람이 정답 diff와 오탐을 표시한 fixture 생성
- 현재 결과의 오탐 수와 중요 변경 누락 수 기록
- 잘못된 bbox 사례를 AI 연결 전에 수정

완료 조건:

- 최소 6개 대표 비교 fixture
- 최소 3개 제작 검수 fixture
- 중요 숫자 변경을 포함한 정답 데이터 존재

### 단계 1. 공통 증거 모델

작업:

- diff, review item, OCR/text block에 안정적인 ID 추가
- evidence bundle 생성기 구현
- crop 참조 및 페이지 좌표 정규화
- 원시 결과 불변성 테스트

완료 조건:

- 같은 입력에서 동일한 evidence ID 생성
- 모든 UI 위치 표시가 기존 엔진 좌표에서 파생

### 단계 2. Mock Provider와 검증기

작업:

- Provider interface와 factory 구현
- Mock provider 구현
- JSON schema, ID 참조, confidence, enum 검증
- timeout, 취소, 1회 재시도

완료 조건:

- 실제 외부 API 없이 compare/preflight 흐름 테스트 가능
- 잘못된 ID를 포함한 응답 거부

### 단계 3. PDF 비교 AI 보강

작업:

- `pdf.compare` version 및 파라미터 갱신
- 비교 executor에 선택적 AI post-pass 연결
- 정책 적용기와 `resolvedReviewItems` 구현
- 기존 비교 UI에 토글과 출처 배지 추가

완료 조건:

- AI off 결과가 기존 결과와 호환
- AI 실패 시 기존 결과 유지
- 숫자 변경은 suppress되지 않음

### 단계 4. 제작 검수 결정론적 엔진

작업:

- `print.preflight.review` capability 등록
- 검수 프로필 타입과 검증기
- 필수 문구, 값, 숫자, 금지 문구, 일관성 규칙
- executor와 report artifact
- 제작 검수 UI와 handoff

완료 조건:

- AI 없이 필수정보와 금지 문구 검사 가능
- 수동 UI에서 같은 executor 사용
- 기준 없는 실행은 정확한 handoff 제공

### 단계 5. 제작 검수 AI 보강

작업:

- 의미 검수와 맞춤법 제안용 payload 구성
- AI 결과를 결정론적 결과와 병합
- 사용자 예외 단어 사전
- 실제 Provider adapter 한 종류 연결

완료 조건:

- 오타 제안에 원문과 evidence ID 존재
- AI가 사용자 기준에 없는 필수 항목을 실패로 만들지 않음

### 단계 6. 공급자 평가

같은 fixture와 evidence bundle을 GPT, Claude, Gemini 후보에 적용한다.

평가 항목:

- critical 변경 누락률
- 전체 오탐률
- 올바른 evidence ID 참조율
- JSON schema 실패율
- 평균 및 p95 응답 시간
- 페이지당 예상 비용
- 한국어 오타와 띄어쓰기 제안 품질

모델 이름이나 홍보 설명으로 공급자를 선택하지 않고 실제 fixture 결과로 결정한다.

## 14. 테스트 계획

### 비교 엔진

- 동일 PDF: AI가 새 변경을 생성하지 않는다.
- 금액 변경: `critical`로 유지된다.
- 모델명 변경: suppress되지 않는다.
- 제품명, 금액, 경고문구 복합 변경: 상세 근거가 분리된다.
- 블록 이동: 내부 픽셀 후보가 과도하게 노출되지 않는다.
- OCR 잡음: low 또는 확인 필요로 처리된다.
- 잘못된 AI diff ID: 응답 거부 후 기본 결과 반환.
- AI timeout: 기본 비교 결과 정상 반환.

### 제작 검수

- 모든 필수정보 존재: pass.
- 필수 모델명 누락: fail/critical.
- 금액 숫자 불일치: fail/critical.
- 금지 문구 존재: fail.
- 페이지별 모델명 불일치: fail 또는 review.
- 브랜드 고유명사: 맞춤법 오류로 올리지 않음.
- 실제 오타: 원문, 제안, 근거 위치 표시.
- 사용자 기준에 없는 항목: 필수 실패로 생성하지 않음.

### capability 및 workflow

- capability 입력 검증
- executor 단위 테스트
- 대표 한국어 자연어 명령 계획 테스트
- report artifact 연결 테스트
- manual handoff와 checkpoint 재개
- 취소, 오류, 재시도
- AI 미설정 환경의 수동 UI 회귀
- TypeScript 검사와 production build

대표 한국어 명령:

```text
이 두 PDF를 비교하고 AI 판단도 같이 보여줘.
이 PDF에서 모델명 LE-0210500과 가격 19,500원이 들어갔는지 검수해줘.
이전 모델명 LE-0210100이 남아 있으면 필수 오류로 표시해줘.
맞춤법과 띄어쓰기는 자동 수정하지 말고 제안만 보여줘.
```

## 15. 보안 및 개인정보

- API 키는 서버 환경변수와 배포 Secret에만 저장한다.
- 브라우저 bundle에 provider SDK key를 포함하지 않는다.
- 로그에 전체 문서 텍스트, 이미지 base64, API 키를 남기지 않는다.
- 원본 PDF 자체는 외부 AI에 바로 전송하지 않는다.
- 사용자가 `AI 전체 문서 검수`를 명시적으로 선택한 경우에만 브라우저에서 만든 검수 전용 압축 PDF와 텍스트 증거 JSON을 전송한다.
- report에는 공급자와 모델명을 남길 수 있지만 인증 정보는 남기지 않는다.
- 외부 AI 전송 여부를 UI에서 사용자가 알 수 있어야 한다.

## 16. 완료 기준

다음 조건을 모두 만족해야 구현 완료로 본다.

1. 기존 수동 PDF 비교 기능이 AI 없이 그대로 동작한다.
2. 원시 `diffs`와 결정론적 `reviewItems`가 AI에 의해 변경되지 않는다.
3. AI 결과는 존재하는 evidence ID만 참조한다.
4. 숫자, 금액, 모델명, 규격 변경은 AI가 숨길 수 없다.
5. AI 장애 시 결정론적 결과가 정상적으로 제공된다.
6. 제작 검수는 사용자가 제공한 기준을 중심으로 동작한다.
7. AI가 사용자 기준에 없는 필수정보를 임의로 추가하지 않는다.
8. 오타와 띄어쓰기는 자동 수정이 아닌 제안으로 표시된다.
9. 결과 카드에서 실제 PDF 근거 위치로 이동할 수 있다.
10. Provider를 바꿔도 내부 결과와 UI 계약이 유지된다.
11. 신규 capability, validator, executor, artifact 규칙이 등록된다.
12. 진행 이벤트, 오류 코드, handoff, 재개가 구현된다.
13. 대표 fixture와 한국어 명령 테스트가 통과한다.
14. TypeScript 검사와 production build가 통과한다.

## 17. 구현 세션용 지시문

아래 문장을 새 구현 세션에 이 문서와 함께 전달한다.

```text
docs/PRINT_COMPARE_PREFLIGHT_AI_IMPLEMENTATION_PLAN.md를 기준으로 구현해줘.

먼저 현재 코드와 기획서의 차이를 조사하고 단계 0부터 순서대로 진행해.
기존 PDF 비교 엔진과 수동 UI는 폐기하거나 약화하지 마.
AI는 원시 diff를 수정하지 않고, 엔진이 만든 evidence ID만 참조하게 해.
NIM 작업 플래너와 문서 검수 Provider는 분리해.
신규 제작 검수 기능은 capability, validator, 공통 executor, artifact,
진행 이벤트, handoff, 대표 한국어 명령 테스트까지 함께 등록해.

현재 dirty worktree의 사용자 변경을 보존하고 관련 없는 파일은 수정하지 마.
각 단계마다 변경 파일, 검증 결과, 남은 위험을 보고하고,
검사-수정-재검사를 반복하지 말고 필요한 검증을 한 번에 수행해.
실제 API 공급자를 선택해야 하는 단계에서는 임의로 정하지 말고
Mock Provider까지 먼저 완성한 뒤 사용자에게 선택 근거와 함께 알려줘.
```

## 18. 2026-08-16 마지막 UI 및 workflow 통합 반영

- `pdf.compare` version 2는 기존 worker 결과에 안정적인 diff/review/evidence ID를 부여하고, 선택적 `/ai-review/comparison` post-pass 뒤에도 `deterministicResults`를 보존한다.
- 숫자·식별자·경고·critical 항목은 suppress하지 않으며, confidence 0.75 미만 결정은 `keep + requiresHumanReview`로 처리한다. suppress는 low severity의 image/layout/OCR noise 후보에만 적용한다.
- 비교 화면은 AI 상태와 경고를 표시하고 `AI 판단 제외하고 보기`로 원본 결정론적 결과를 복원한다. AI 미설정·실패 시 기본 결과를 그대로 사용한다.
- `PreflightTab`은 검수 PDF와 붙여넣은 정보 또는 TXT·MD·CSV·PDF·PPTX 기준 자료를 브라우저 안에서 추출해 로컬 규칙으로 정리한다. 구형 PPT는 계속 명시적으로 경고하며, PDF 페이지의 네이티브 문자가 부족하면 로컬 OCR로 보완한다.
- 자동 정리된 기준은 출처·기대값·예상 페이지를 먼저 보여주며, 고급 설정에서만 개별 규칙을 수정한다. 상태 필터, 페이지 안내, JSON 보고서 다운로드를 제공하고 `createPrintPreflightExecutor`를 직접 사용한다.
- 프로필이 없는 대화 작업은 `preflight.profile.confirmed` checkpoint와 PDF를 제작 검수 화면에 전달한다. 수동 화면이 만든 `report` artifact를 runner에 반환해 같은 workflow를 재개한다.
- App 전역 메뉴, 홈 직접 작업 레일과 하단 dock에 제작 사전검수 진입점을 추가했다.

## 19. 로컬 윤곽선 PDF OCR 보완

- `extractPdfTextWithLocalOcr`는 먼저 네이티브 텍스트를 추출하고, 정규화된 문자가 24자 미만인 페이지만 로컬 OCR 서버에 요청한다. 네이티브 텍스트가 충분한 페이지는 다시 OCR하지 않는다.
- `/preflight-ocr`는 loopback 요청만 받고 원본 PDF를 외부로 보내지 않는다. 한국어·영어·중국어 간체 학습 데이터는 설치된 로컬 패키지만 사용한다.
- 기본 요청 해상도는 450 DPI이지만, 초대형 벡터 페이지는 픽셀 상한에 맞춰 300·240·200·180·150 DPI 순으로 자동 하향한다. 큰 페이지는 겹치는 타일로 나눠 작은 글자를 가능한 한 보존한다.
- OCR 근거에는 페이지, 정규화 좌표, 줄별 신뢰도, 실제 렌더링 DPI를 저장한다. UI는 처리 페이지와 평균 신뢰도를 표시한다.
- 중요한 항목이 낮은 신뢰도의 OCR 근거에만 의존하면 통과로 확정하지 않고 `직접 확인 필요`로 낮춘다. OCR 실패도 네이티브 결과를 버리지 않으며 경고와 함께 로컬 규칙 검수를 계속한다.

## 20. 로컬 언어 검수 범위

- 로컬 기본 검수는 외부 언어 모델이나 범용 형태소 분석기를 사용하지 않는다.
- 숫자·단위·전화번호·비교 기준과 코드에 명확히 정의된 소수의 기본 표기 규칙만 검사한다.
- 일반 문맥의 맞춤법·띄어쓰기를 포괄적으로 검사했다고 표시하지 않는다.
- 향후 GPT provider를 연결할 때도 provider-neutral 결과 계약과 AI/로컬 결과 경계를 유지한다.

## 21. 전체 문서 AI 검수 패키지와 Codex Bridge

### 검수 패키지

- 브라우저가 원본 PDF의 각 페이지를 순서대로 로컬 렌더링하여 검수 전용 JPEG PDF를 만든다. 이미지 생성 모델이나 외부 이미지 API는 사용하지 않는다.
- 기본 `작은 글씨 우선` 프리셋은 240 DPI에서 시작하고, 목표 용량을 넘으면 220·200·180 DPI 및 JPEG 품질을 단계적으로 낮춘다.
- 목표 용량은 35 MiB, 서버 하드 제한은 PDF와 텍스트 증거를 합쳐 42 MiB다. 제한을 지킬 수 없으면 저화질 결과를 임의 전송하지 않고 오류로 중단한다.
- 추출 텍스트, 페이지 번호, 정규화 좌표, confidence와 안정적인 evidence ID는 별도 JSON으로 보존한다.
- manifest에는 원본·패키지 SHA-256, 페이지 수, 최종 DPI·품질, 바이트 크기와 schema/prompt version을 기록한다.

### Provider 중립 실행

- UI와 executor는 `configured`, `codex_bridge`, `openai` 중 하나를 명시적으로 선택하며 공급자별 응답은 기존 `PreflightAiReview` 계약으로 정규화한다.
- `codex_bridge`는 서버가 `codex_bridge/preflight` 작업 폴더에 읽기 전용 요청을 만들고 Codex CLI를 일회 실행한다. 페이지 이미지는 로컬 파일 첨부일 뿐 생성 API를 호출하지 않는다.
- `openai`는 서버의 `OPENAI_API_KEY`와 `AI_PREFLIGHT_MODEL`만 사용하여 Responses API에 압축 PDF와 텍스트 JSON을 함께 보낸다. 키는 브라우저 번들에 포함하지 않는다.
- Codex Bridge와 OpenAI 모두 페이지별 검토 후 문서 전체의 모델명·전화번호·단위·문체 일관성을 교차 검토한다.
- AI 모드가 실패하면 로컬 결과를 AI 결과인 것처럼 대신 표시하지 않는다. 실패 상태를 분명히 보여주고 사용자가 로컬 기본 검수를 새로 선택할 수 있게 한다.

### 실행과 전환

- 개발 환경에서는 제작 검수 시작 화면에서 `Codex Bridge`, `OpenAI API`, `서버 기본값`을 선택할 수 있다.
- Codex 자동 실행은 `CODEX_PREFLIGHT_AUTO_RUN=true`로 켜며, 수동 worker는 `npm.cmd run codex:preflight:watch`로 실행한다.
- 정밀 검수 기본값은 `gpt-5.6-sol` + `medium`이며, 필요하면 `CODEX_PREFLIGHT_MODEL`과 `CODEX_PREFLIGHT_REASONING_EFFORT`로 명시적으로 덮어쓸 수 있다.
- 실제 API 전환은 `AI_PREFLIGHT_DOCUMENT_PROVIDER=openai`, `OPENAI_API_KEY`, `AI_PREFLIGHT_MODEL`을 서버 환경변수 또는 배포 Secret에 설정한다.
- 결과 화면은 실제 provider/model, 원본 대비 검수 패키지 용량, 최종 DPI와 전체 페이지 검토 여부를 표시한다.
