# Step 04 — AI 중심 홈 재구성

## 1. 변경 목적
홈을 전체 기능 카탈로그가 아니라 `AI에게 작업을 요청하거나 직접 도구로 이동하는 시작 화면`으로 명확히 했다.

## 2. 주요 변경 파일
- `src/features/home/AssistantConversation.tsx`
- `src/App.tsx`
- `src/app/toolCatalog.ts`

## 3. 실제 변경
- 중앙의 AI 자연어 입력과 파일 첨부를 홈의 첫 행동으로 유지했다.
- 추천 명령은 3개로 제한했다.
- Quick Start는 Catalog에서 최대 3개만 파생한다.
- 최근 작업은 실제 저장된 conversation metadata만 사용하며, 데이터가 없을 때 `아직 저장된 작업이 없습니다.` 빈 상태를 표시한다.
- Sidebar의 직접 작업 진입은 AI 서버 상태와 독립적으로 유지했다.
- 기존 대화 timeline, planning/running/completed/failed/manual waiting 상태와 Artifact/Handoff CTA는 유지했다.

## 4. 보존한 기능
Conversation persistence, work plan adapter, workflow runner, artifact repository, manual/hybrid handoff, retry/cancel/resume 흐름을 제거하거나 우회하지 않았다.

## 5. 검증
- `npm run verify:workflow` — PASS
- `npm run verify:hybrid-capabilities` — PASS
- `npm run verify` — PASS, 웹 검증 41개 전체 통과
- `npm run build` — PASS

## 6. 시각/회귀 검증
실제 Chrome DOM 검증에서 홈에 `최근 작업`, `빠른 시작`이 존재하고 Quick Start 버튼이 정확히 3개임을 확인했다. 900/1100/1440px에서 수평 overflow가 없었다.

## 7. 발견 문제와 수정
Sidebar에서 최근 작업을 제거하면서 접근성이 사라질 수 있어 홈의 보조 영역으로 옮겼다. 가짜 최근 작업 데이터는 추가하지 않았다.

## 8. 남은 위험
AI 서버 자체의 외부 가용성은 UI 리팩터링 범위 밖이다. 서버 장애 시에도 직접 도구 진입은 유지된다.

## 9. 단계 판정
**PASS**
