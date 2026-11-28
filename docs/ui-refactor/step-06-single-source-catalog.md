# Step 06 — UI Catalog Single Source of Truth

## 1. 변경 목적
화면마다 중복되던 기능 이름, 순서, 그룹, 아이콘, 이미지 submode 정의를 하나의 UI Catalog에서 파생하도록 정리했다.

## 2. 주요 변경 파일
- 추가: `src/app/toolCatalog.ts`
- 수정: `src/app/navigation.ts`
- 수정: `src/ui/shell/GlobalSidebar.tsx`
- 수정: `src/features/home/AssistantConversation.tsx`
- 수정: `src/features/images/ImageToolkitTab.tsx`
- 수정: `src/App.tsx`
- 삭제: `src/ui/shell/GlobalHeader.tsx`
- 삭제: `src/ui/shell/GlobalNavigation.tsx`

## 3. 실제 변경
- `TOOL_CATALOG`를 UI Metadata의 기준으로 만들었다.
- Sidebar 그룹/항목, Navigation, Home Quick Start를 Catalog에서 파생한다.
- 이미지 세부 기능은 `IMAGE_SUB_TOOLS`에서 파생한다.
- 기존 `homeRailItems`, `homeCommandSuggestions` 등 죽은/중복 UI 상수를 제거했다.
- AI 명령 라우팅에 필요한 최소 target 정보만 Catalog 기반으로 사용하도록 축소했다.
- 더 이상 사용하는 곳이 없는 상단 `GlobalHeader/GlobalNavigation`을 제거했다.

## 4. 책임 경계
UI Catalog는 `이름/그룹/순서/아이콘/tab/submode/Quick Start/Sidebar 노출`을 담당한다. Capability Registry는 실제 실행 가능 여부, 입력/출력, 파라미터, Executor, Handoff, Chain 책임을 계속 가진다.

## 5. 검증
- `npm run lint` — PASS
- `npm run build` — PASS
- `npm run verify` — PASS, 41개 웹 검증 전체 통과
- Capability Registry registration/lookup/mode/input/parameter validation — PASS
- Workflow registry blocking — PASS
- Hybrid catalog routing — PASS

## 6. 시각/회귀 검증
실제 DOM에서 Sidebar의 `문서 / 검수 / 미디어` 그룹을 확인했다. PDF 병합/PDF 비교/이미지 툴킷/GIF 생성으로 직접 이동했을 때 Sidebar가 유지되고 해당 항목 active 상태가 정상이며 상단 GlobalNavigation이 존재하지 않음을 확인했다.

## 7. 발견 문제와 수정
`App.tsx`에 홈 기능 목록과 명령 라우팅용 workspace metadata가 함께 중복되어 있었다. UI 표현 정보는 Catalog로 이동하고 라우팅은 Catalog에서 파생한 최소 target만 사용하도록 정리했다.

## 8. 남은 위험
Capability Registry와 UI Catalog는 목적이 다르므로 완전히 하나의 객체로 합치지 않았다. 신규 기능 추가 시 AGENTS.md 규칙대로 Capability 등록과 UI Catalog 등록을 함께 수행해야 한다.

## 9. 단계 판정
**PASS**
