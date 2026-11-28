# 인쇄물 AI 전체 대조 리팩터링 기획

## 1. 목적

한국에서 제작한 인쇄물 원본(Before)을 중국에 전달한 뒤, 중국에서 수정하여 돌려보낸 파일(After)에 **의도하지 않은 의미 있는 변경**이 생겼는지 빠짐없이 확인한다.

검수 성향은 `놓침 최소화(recall-first)`로 한다. 애매한 차이는 버리지 않고 `확인 필요`로 남긴다.

중요하게 잡아야 하는 변경 예시:
- 문구 추가/삭제/수정
- 숫자, 모델명, 인증번호, 연락처, 바코드 등 식별 정보 변경
- 제품 사양, 중량, 치수, 정격값 변경
- 이미지/로고 교체 또는 의미 있는 시각 요소 변경
- 박스 전개도 자체 크기, 면 크기, 비율, 구조 변경

우선적으로 무시하거나 낮은 중요도로 처리할 변경 예시:
- 대지에서 전개도 전체가 통째로 이동
- 동일 내용의 미세 위치 이동
- 렌더링/안티앨리어싱 차이
- 의미 없는 OCR 노이즈

## 2. 유지해야 하는 기존 기능

기존 비교 뷰어는 그대로 유지한다.

- 듀얼 Before | After 비교
- 슬라이드/스와이프 비교
- 투명도 오버레이 비교
- 줌, 페이지 이동, 동기 스크롤
- 변경점 위치 표시 및 해당 위치 이동
- AI 없이 사람이 직접 비교할 수 있는 육안 검수 모드

AI 기능은 기존 수동 비교 UX를 대체하지 않고 그 위에 변경점 탐지와 판정을 추가한다.

## 3. 목표 구조

```text
Before PDF + After PDF
        ↓
[로컬 전처리]
페이지 매칭 / 좌표 정규화 / 텍스트 추출 / 치수 측정 / 압축
        ↓
[AI Pair Review Package]
경량 Before + 경량 After + 텍스트/기하 정보 + 로컬 힌트
        ↓
[GPT-5.6 Sol / medium]
전체 페이지 쌍 독립 대조
        ↓
의미 있는 변경 후보
        ↓
필요한 영역만 고해상도 2차 확인
        ↓
[사람 최종 판정]
수정 필요 / 정상 변경 / 확인 필요 / 무시
        ↓
기존 듀얼·슬라이드·오버레이 뷰어에서 위치 확인
```

## 4. 로컬 엔진의 새 역할

현재 로컬 비교엔진을 삭제하지 않고 **판정 엔진 → AI 전처리 엔진**으로 축소한다.

### 로컬이 계속 담당

1. 페이지 수, MediaBox/CropBox, 페이지 크기 비교
2. Before/After 페이지 매칭
3. 전체 translation/rotation/scale 추정 및 좌표 정규화
4. 네이티브 텍스트 추출
5. 텍스트가 부족한 페이지만 로컬 OCR
6. 전개도/콘텐츠 bounding box 및 실측 기하 정보 추출
7. 페이지/전개도 실제 크기 변화와 같이 수학적으로 확정 가능한 값 계산
8. 저비용 coarse pixel diff/heatmap 생성
9. AI용 PDF와 페이지 이미지 압축

### 로컬이 하지 않을 것

- 차이가 의미 있는지 최종 판정
- 로컬 후보에 없다는 이유로 차이를 제외
- 미세 차이를 임계값 하나로 최종 suppress
- 변경의 업무상 중요도를 최종 결정

로컬 diff는 AI의 `hint`이며 AI의 검색 범위를 제한하지 않는다.

## 5. AI 전송 패키지

사전검수 `reviewPackage` 패턴을 재사용하여 `ComparisonPairReviewPackage`를 만든다.

### 기본 1차 패키지

- `before-review.pdf`: 전체 Before 경량 PDF
- `after-review.pdf`: 전체 After 경량 PDF
- `comparison-evidence.json`
  - 페이지 매칭
  - Before/After 추출 텍스트
  - 페이지 크기/box 정보
  - 전개도/콘텐츠 bbox 측정값
  - 로컬 coarse diff hint
  - 안정적인 evidence ID
- manifest
  - schemaVersion
  - pageCountBefore / pageCountAfter
  - 압축 전후 용량
  - render DPI
  - SHA-256

### 압축 기본값

- 전체 탐색은 약 120~150 DPI 수준부터 시작
- 작은 글자 식별이 필요한 문서는 사전검수의 small-text 압축 정책 재사용
- JPEG/경량 PDF를 사용하되 글자가 깨지는 수준까지 압축하지 않음
- Before와 After의 렌더 조건은 반드시 동일하게 유지

## 6. AI의 역할

AI는 로컬 후보를 검토하는 보조자가 아니라 **전체 Before/After 문서를 직접 비교하는 주 판정자**다.

AI 지침 핵심:

1. 모든 페이지 쌍을 확인한 뒤 결론을 낸다.
2. 로컬 diff hint 밖에서도 변경점을 독립적으로 찾는다.
3. `못 찾는 것보다 확인 필요로 남기는 것`을 우선한다.
4. 전체 도면의 동일한 translation은 의미 있는 변경으로 과대평가하지 않는다.
5. 내용/숫자/식별정보/경고/이미지/실제 도면 치수 변화는 우선적으로 보고한다.
6. 위치만 달라지고 내용·크기·형상이 동일하면 낮은 중요도 또는 nuisance로 분류한다.
7. 이미지가 불명확하면 임의 확정하지 말고 `확인 필요`로 보고한다.
8. 로컬 측정값과 이미지 판단이 충돌하면 불확실성을 명시한다.

## 7. AI 결과 계약

```ts
type ComparisonFinding = {
  id: string;
  category:
    | 'identifier'
    | 'number'
    | 'copy'
    | 'warning'
    | 'barcode'
    | 'image'
    | 'dieline'
    | 'geometry'
    | 'layout'
    | 'other';
  severity: 'critical' | 'high' | 'medium' | 'low';
  pageBefore?: number;
  pageAfter?: number;
  beforeText?: string;
  afterText?: string;
  bboxBefore?: NormalizedBBox;
  bboxAfter?: NormalizedBBox;
  description: string;
  suggestedDisposition: 'fix_required' | 'review' | 'likely_nuisance';
  confidence: number;
  evidenceIds: string[];
};
```

AI는 최종 `정상 변경` 여부를 확정하지 않는다. 그것은 사람의 판정으로 남긴다.

## 8. 비용 최적화: 2단 검수

### 1차: 전체 문서 저비용 탐색

- 전체 Before/After를 경량화하여 한 번에 검수
- GPT-5.6 Sol
- reasoning `medium`
- 전체 변경 후보와 신뢰도를 생성

### 2차: 필요한 영역만 정밀 확인

아래 조건만 고해상도 crop을 다시 보낸다.

- AI confidence가 낮음
- 미세 숫자/모델명/인증번호 판독이 불확실함
- 전개도 선/치수 변화 여부가 애매함
- 1차 이미지 압축 때문에 시각 차이 확정이 어려움

전체 문서를 두 번 고해상도로 보내지 않는다.

## 9. 사람 최종 확인 UI

기존 비교 뷰어 오른쪽에 사전검수 스타일의 변경점 패널을 둔다.

각 AI 결과에는 다음을 표시한다.

- 중요도와 카테고리
- Before → After 값
- AI 설명
- 신뢰도
- 페이지/위치
- 원본 AI 판정
- 사람 최종 판정

사람 최종 상태:

- `수정 필요`: 중국 수정본에서 되돌리거나 수정해야 함
- `정상 변경`: 의도적으로 바뀐 내용임
- `확인 필요`: 담당자가 추가 확인해야 함
- `무시`: 위치 이동/렌더 노이즈 등 무의미한 차이

AI 판정과 사람 판정은 별도 필드로 보존한다.

변경점 카드를 누르면 현재 뷰어가 해당 페이지/영역으로 이동한다. 그 상태에서도 사용자는 자유롭게 `듀얼 / 슬라이드 / 오버레이`를 전환한다.

## 10. Provider 구조

```text
ComparisonDocumentReviewService
          │
   ┌──────┴──────┐
   ▼             ▼
Codex Bridge   OpenAI API
   │             │
   └──────┬──────┘
          ▼
ComparisonFinding[]
```

기본 AI 설정:

- model: `gpt-5.6-sol`
- reasoning: `medium`

환경변수로 명시한 값은 기본값보다 우선한다.

Codex Bridge와 OpenAI Responses API가 동일한 JSON 계약을 반환하게 하여 UI와 검수 로직은 provider를 알 필요가 없도록 한다.

## 11. 토큰/비용 기록

AI 실행 결과에 provider 사용량을 함께 저장한다.

- input tokens
- cached input tokens
- output tokens
- reasoning tokens(제공되는 경우)
- 총 tokens
- 예상/실제 API 비용
- 모델명
- reasoning effort

Codex CLI에서 세부 usage가 제공되지 않으면 최소 `total tokens`를 기록하고 비용은 `추정`으로 표시한다. OpenAI API에서는 응답 usage를 이용해 실제 계산한다.

## 12. 구현 순서

### Phase 1 — 공통 계약/패키지
- `ComparisonPairReviewPackage` 구현
- Before/After 동일 조건 압축
- 텍스트/페이지/geometry evidence 생성
- 안정 ID 및 manifest

### Phase 2 — GPT 전체 비교
- comparison 전용 Codex Bridge job store/runner
- GPT-5.6 Sol medium
- 전체 페이지 독립 대조 prompt
- Structured JSON validation
- 기존 로컬 diff는 hint로만 전달

### Phase 3 — Human-in-the-loop UI
- 기존 듀얼/슬라이드/오버레이 뷰어 유지
- 우측 AI finding 패널
- 결과 클릭 → 페이지/영역 이동
- 수정 필요/정상 변경/확인 필요/무시
- AI 원본 판단과 사람 판단 분리 저장

### Phase 4 — 고해상도 2차 검수/비용 최적화
- low-confidence finding만 crop 재검수
- 중복 AI 호출 제거
- package 크기/토큰/비용 로그

### Phase 5 — OpenAI API 전환 검증
- Codex Bridge와 동일 계약의 Responses API adapter
- provider 설정만 변경해 전환
- 실제 usage/cost 기록

## 13. Acceptance Criteria

1. 기존 듀얼/슬라이드/오버레이/육안검수 기능이 그대로 동작한다.
2. 전체 전개도가 대지에서 이동한 샘플은 중요 변경으로 과대 탐지하지 않는다.
3. 모델명/숫자/인증번호/주의문구가 바뀐 샘플은 반드시 변경점으로 나온다.
4. 박스 전개도의 실제 크기를 변경한 샘플을 geometry/dieline 변경으로 잡는다.
5. 로컬 diff 후보가 없는 테스트 변경도 AI 전체 비교에서 발견할 수 있다.
6. 불확실한 차이는 삭제하지 않고 `확인 필요`로 남긴다.
7. AI finding을 클릭하면 기존 뷰어가 해당 위치로 이동한다.
8. 사람이 최종 상태를 수정할 수 있고 AI 원본 결과는 보존된다.
9. Codex Bridge와 OpenAI API가 같은 결과 스키마를 사용한다.
10. AI 실행마다 model/reasoning/usage가 보고서에 남는다.
11. 신규/변경 capability는 AI capability registry에 등록하고 직접 작업 경로도 유지한다.
