# Step 02 — 전역 Sidebar / Shell 통일

## 변경 목적
홈은 좌측 Sidebar, 기능 화면은 상단 GlobalNavigation을 사용하던 이중 내비게이션 체계를 하나의 전역 Shell로 통일했다.

## 수정 파일
- `src/ui/shell/GlobalSidebar.tsx` 신규
- `src/ui/shell/AppShell.tsx`
- `src/ui/shell/ContentFrame.tsx`
- `src/App.tsx`
- `src/ui/shell/GlobalHeader.tsx` 삭제
- `src/ui/shell/GlobalNavigation.tsx` 삭제

## 실제 변경
- `AppShell` 최상위에 항상 유지되는 좌측 Sidebar 추가.
- 홈 전용 Sidebar 제거.
- 기능 화면 상단 GlobalHeader/GlobalNavigation 제거.
- Sidebar 224px / 접힘 72px 규칙 통일.
- 기능 본문 최대폭을 1040px 기준으로 정리.
- 상단 Header 높이를 빼던 studio 높이 계산을 `100dvh` 기준으로 수정.

## 보존한 항목
- `activeTab` 기반 기존 기능 전환.
- `onHomeRequest`를 통한 홈 작업 초기화.
- edge-to-edge 기능 화면의 기존 동작.
- 수동 기능과 AI Handoff의 `setActiveTab` 흐름.

## 검증
- `npm run lint` — PASS.
- `npm run build` — PASS.
- Chrome CDP 실제 렌더: 홈/병합/비교/이미지/GIF에서 전역 Sidebar 존재 — PASS.
- 각 기능 페이지에서 `aria-current="page"` 활성 메뉴 존재 — PASS.
- 기능 페이지에서 기존 상단 `header nav[aria-label="기능 메뉴"]` 미존재 — PASS.
- 1440px 기능 화면에서 수평 overflow 없음 — PASS.

## 단계 판정
**PASS**
