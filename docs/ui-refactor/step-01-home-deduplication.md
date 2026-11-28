# Step 01 — 홈 기능 중복 제거

## 변경 목적
홈에서 좌측 기능 메뉴와 하단 기능 Dock, 숨김 레거시 기능 카드가 동일 기능을 반복 노출하던 구조를 제거하고 홈을 AI 작업 시작 화면으로 단순화했다.

## 수정 파일
- `src/App.tsx`

## 실제 변경
- 홈 하단 `workspaceGroups` 기반 기능 바로가기 Dock 제거.
- `homeToolsExpanded` 상태 및 관련 레이아웃 보정 제거.
- `display:none`으로 남아 있던 `featureCards` 기반 레거시 홈 전체 제거.
- 레거시 카드용 `FeatureCard`/`featureCards` 메타데이터 제거.
- AI 명령 라우팅에 필요한 내부 기능 target은 이 단계에서 보존.

## 보존한 항목
- AI 대화 입력/파일 첨부.
- 기존 Conversation/Workflow 상태.
- 모든 수동 기능 진입 경로.
- Capability/Executor/Handoff/Resume 로직.

## 검증
- `npm run lint` — PASS.
- `npm run build` — PASS.
- 최종 Chrome CDP E2E에서 `[aria-label="기능 바로가기"]` 미존재 확인 — PASS.
- 최종 Chrome CDP E2E에서 `Print Studio Desk` 레거시 홈 미렌더 확인 — PASS.
- 홈 1440/1100/900px 실제 렌더에서 수평 overflow 없음 — PASS.

## 발견된 문제와 조치
초기 수정 후 `resetHomeWorkspace`에 남아 있던 `setHomeToolsExpanded(false)` 참조로 TypeScript 오류가 1건 발생했다. 해당 죽은 참조를 제거한 뒤 lint/build를 재실행해 통과했다.

## 단계 판정
**PASS**
