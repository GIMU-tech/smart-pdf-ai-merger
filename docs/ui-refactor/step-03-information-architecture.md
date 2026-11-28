# Step 03 — 전역/하위 기능 계층 분리

## 1. 변경 목적
전역 Sidebar에는 사용자가 직접 진입하는 상위 도구만 노출하고, 이미지의 세부 처리 모드는 이미지 툴킷 내부로 내려 전역 IA와 로컬 IA를 분리했다.

## 2. 주요 변경 파일
- `src/app/toolCatalog.ts`
- `src/app/navigation.ts`
- `src/ui/shell/GlobalSidebar.tsx`
- `src/features/images/ImageToolkitTab.tsx`
- `src/App.tsx`

## 3. 실제 변경
- 전역 그룹을 `문서 / 검수 / 미디어`로 정리했다.
- 문서: PDF 병합, PDF 분리, 인쇄용 변환.
- 검수: PDF 비교, 사전검수, 파일 뷰어.
- 미디어: 이미지 툴킷, GIF 생성.
- 이미지의 `크기 변경 / 이어붙이기 / 자르기 / HTML 수집`은 전역 메뉴에서 제거하고 이미지 툴킷 내부 모드로 유지했다.
- AI 명령 및 Handoff가 특정 이미지 모드로 직접 진입하는 `imageMode` 경로는 보존했다.

## 4. 보존한 기능
Capability Registry, Executor, Workflow chain, manual/hybrid handoff 및 이미지 `targetMode` 직접 진입 구조는 변경하지 않았다.

## 5. 검증
- `npm run lint` — PASS
- `npm run build` — PASS
- `npm run verify:image-workflow` — PASS
- `npm run verify:image-workflow:backend` — PASS
- `npm run verify:hybrid-capabilities` — PASS
- `npm run verify:workflow` — PASS

## 6. 시각/회귀 검증
실제 Chrome 렌더에서 Sidebar에 상위 도구만 노출되는 것을 확인했다. 이미지 툴킷 진입 후 기존 4개 모드가 내부 작업 흐름으로 유지되는 코드 경로와 전체 verify를 확인했다.

## 7. 발견 문제와 수정
기존에는 이미지 세부 기능과 상위 기능이 동일 레벨의 전역 메뉴처럼 취급될 수 있었다. 이를 Catalog의 상위 도구와 `IMAGE_SUB_TOOLS`로 분리했다.

## 8. 남은 위험
이미지 툴킷 자체 UI는 기능 밀도가 높으므로 향후 내부 Inspector/Toolbar 단위의 추가 UX 정리는 가능하다. 이번 단계에서는 기능 회귀를 피하기 위해 처리 로직은 변경하지 않았다.

## 9. 단계 판정
**PASS**
