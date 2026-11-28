# GANI FLOW UI 구조 개선 — 구현·검증 체크리스트

## 0. 작업 절대 원칙
- [ ] 기존 `smart-pdf-&-ai-merger` worktree를 수정하지 않는다.
- [ ] 기존 dirty 변경사항을 checkout/reset/stash하지 않는다.
- [x] UI 개선 전용 branch `ui/refactor-20260818` 생성.
- [x] UI 개선 전용 worktree `smart-pdf-ui-refactor` 생성.
- [x] 기존 dirty 상태의 tracked diff 및 필요한 untracked 소스 파일을 새 worktree에 복제.
- [ ] 모든 구현은 새 worktree에서만 수행한다.
- [ ] 기존 PDF/이미지/GIF/비교/사전검수/뷰어 기능을 보존한다.
- [ ] Capability ID/Registry/Executor/Handoff/Workflow resume 구조를 훼손하지 않는다.
- [ ] AI 서버 장애가 수동 기능 사용을 막지 않도록 유지한다.

## 1단계 — 홈 기능 중복 제거
### 구현
- [ ] 홈 좌측 전역 기능 목록과 중앙 기능 목록 중복을 제거한다.
- [ ] 홈의 역할을 기능 카탈로그가 아니라 작업 시작 화면으로 명확히 한다.
- [ ] 중앙 전체 기능 카탈로그는 제거하거나 최소화한다.
- [ ] Quick Start는 최대 3~4개 핵심 항목만 노출한다.
- [ ] 상위 기능과 하위 기능을 같은 시각 레벨로 노출하지 않는다.
- [ ] 숨김/레거시 `featureCards` 등이 DOM/Layout에 영향을 주지 않도록 제거한다.
### 정렬
- [ ] 제목/설명/AI 입력/보조 섹션의 좌측 기준선을 통일한다.
- [ ] `translate-y` 등 임의 위치 보정을 제거하고 정상 document flow로 정렬한다.
- [ ] 화면 높이에 따른 비정상적 위치 이동을 제거한다.
### 검증
- [ ] 동일 기능이 홈에서 불필요하게 반복 노출되지 않는다.
- [ ] 홈 첫 행동이 명확하다.
- [ ] lint/type/build 관련 사용 가능한 검증 명령 통과.
- [ ] 홈 시각 검증 통과.
- [ ] 주요 기능 진입 검증 통과.
- [ ] `step-01-home-deduplication.md` 작성.

## 2단계 — 전역 Sidebar와 기능 페이지 구조 통일
### 구현
- [ ] 전역 기능 탐색 위치를 Sidebar 하나로 통일한다.
- [ ] 기능 페이지 상단에서 동일 전역 기능 메뉴를 반복하지 않는다.
- [ ] Sidebar 위치/폭, Header 높이를 페이지마다 동일하게 유지한다.
- [ ] 현재 선택 기능을 명확히 표시한다.
### 기능 페이지 Layout
- [ ] `Page Header → 입력 → 설정 → 실행 → 결과` 순서를 기본 규칙으로 사용한다.
- [ ] Header 아래 콘텐츠 상단 여백과 좌우 Padding을 통일한다.
- [ ] 제목과 작업영역의 좌측 기준선을 통일한다.
### 검증
- [ ] 홈→기능, 기능→기능 이동 시 Shell 구조가 변하지 않는다.
- [ ] AI Handoff 기반 탭 이동이 유지된다.
- [ ] 관련 빌드/검증 통과.
- [ ] `step-02-global-shell.md` 작성.

## 3단계 — 전역 기능과 하위 기능 계층 분리
### 전역 IA
- [ ] 문서: PDF 병합/분리/인쇄용 변환.
- [ ] 검수: PDF 비교/사전검수/파일 뷰어.
- [ ] 미디어: 이미지 툴킷/GIF 생성.
### 이미지 툴킷 내부
- [ ] 크기 변경/이어붙이기/분할/HTML 수집은 이미지 툴킷 내부 서브 기능으로만 표현한다.
- [ ] `targetMode` 직접 진입 및 AI Handoff를 유지한다.
- [ ] 서브 내비게이션 패턴을 하나로 통일한다.
### 검증
- [ ] 전역/로컬 기능 계층이 시각적으로 구분된다.
- [ ] 이미지 4개 기능 정상 동작/진입 확인.
- [ ] 관련 workflow/image verify 통과.
- [ ] `step-03-information-architecture.md` 작성.

## 4단계 — 홈을 AI 중심 작업 시작 화면으로 재구성
### AI 작업 입력
- [ ] 파일 첨부/자연어 요청/실행 CTA가 첫 화면에서 명확하다.
- [ ] 지원하지 않는 AI 기능을 과장하지 않는다.
### 보조 영역
- [ ] 실제 데이터 없는 최근 작업은 가짜 데이터로 만들지 않는다.
- [ ] Quick Start는 전체 기능을 복제하지 않는다.
- [ ] AI 서버가 꺼져도 Sidebar의 직접 작업은 가능하다.
### AI 대화
- [ ] 사용자/AI 메시지, 진행/완료/실패/수동대기 상태가 명확하다.
- [ ] 결과 Artifact 다운로드/편집기 열기/Handoff CTA를 유지한다.
### 검증
- [ ] 자동 작업 및 Manual/Hybrid Handoff 회귀 검증.
- [ ] workflow verify/build 통과.
- [ ] `step-04-ai-home.md` 작성.

## 5단계 — AI 생성형 SaaS 느낌 제거
### Visual System
- [ ] 기능별 무지개 Accent를 Neutral + 브랜드 포인트 중심으로 축소한다.
- [ ] Success/Warning/Error만 의미 색상으로 분리한다.
- [ ] `font-black` 남발을 줄이고 본문 400~500, 제목 600~700 중심으로 정리한다.
- [ ] 일반 Surface radius를 8~12px 중심으로 정리한다.
- [ ] 불필요한 Pill/rounded-3xl/과도한 Shadow를 제거한다.
- [ ] Hover scale/떠오르기 등 의미 없는 Motion을 제거한다.
- [ ] Dot/Grid/Blur/Gradient 장식을 최소화한다.
- [ ] 카드 안의 카드 반복을 줄이고 Row/List/Workspace/Inspector 느낌을 강화한다.
### 검증
- [ ] 홈과 기능 페이지가 하나의 제품처럼 보인다.
- [ ] 주요 해상도에서 정렬/대비/밀도 검증.
- [ ] 기존 Interaction 회귀 없음.
- [ ] `step-05-visual-system.md` 작성.

## 6단계 — UI 기능 정의 Single Source of Truth 구축
### 조사
- [ ] `featureCards`, `homeRailItems`, `workspaceGroups`, `APP_NAVIGATION_ITEMS` 중복을 조사한다.
- [ ] Capability Registry와 UI Catalog 책임 경계를 명확히 한다.
### Catalog
- [ ] `src/app/toolCatalog.ts` 등 단일 UI Metadata 소스를 만든다.
- [ ] id/capability/tab/group/order/label/title/description/icon/submode/quickStart/sidebar 메타데이터를 정의한다.
- [ ] Sidebar/Navigation/Home Quick Start/Page title/그룹을 Catalog에서 파생한다.
- [ ] 실행/입출력/파라미터/Handoff/Chain은 Capability Registry 책임으로 유지한다.
### 레거시 제거
- [ ] 중복 UI 상수/숨김 DOM/dead import/dead CSS를 제거한다.
### 검증
- [ ] 기능 순서/이름의 화면별 불일치 가능성을 제거한다.
- [ ] Capability ID와 AI Workflow 동작을 유지한다.
- [ ] 전체 verify/build 통과.
- [ ] `step-06-single-source-catalog.md` 작성.

## 단계별 공통 검증 절차
- [ ] 변경 파일 및 의도하지 않은 변경 확인.
- [ ] 원본 worktree 무변경 확인.
- [ ] TypeScript/lint/build 중 프로젝트에 존재하는 검증 명령 실행.
- [ ] 단계 관련 verify/test 실행.
- [ ] Runtime console 오류 확인.
- [ ] 홈 및 주요 기능 진입 확인.
- [ ] Sidebar/뒤로가기/기능 이동/AI Handoff 영향 확인.
- [ ] Desktop/중간/작은 폭 시각 검증.
- [ ] 실패 시 같은 단계 안에서 수정 후 재검증.
- [ ] 모든 필수 항목 통과 후 단계 보고서에 `PASS` 기록.

## 단계 보고서 양식
각 `step-XX-*.md`에 다음을 기록한다.
1. 변경 목적
2. 추가/수정/삭제 파일
3. 실제 UI/Component/Navigation/CSS/Data 변경
4. 보존한 기능/Capability/Executor/Handoff
5. 실행한 검증 명령과 PASS/FAIL
6. 시각/회귀 검증 결과
7. 발견 문제와 수정 내용
8. 남은 위험
9. 단계 판정: PASS 또는 FAIL

## 최종 통합 검증
### 기능
- [ ] PDF 병합/분리/인쇄용 변환/비교/사전검수/뷰어 정상.
- [ ] 이미지 크기 변경/이어붙이기/분할/HTML 수집 정상.
- [ ] GIF 생성/영상→GIF 정상.
### AI
- [ ] 일반 대화/자동 작업/다단계 이미지 작업/Hybrid/Manual Handoff/Resume/Unsupported 처리 정상.
- [ ] AI 서버 오류 시 직접 작업 정상.
### UI
- [ ] 전역 메뉴 중복 없음.
- [ ] Sidebar/기능 Header/본문 기준선 통일.
- [ ] 전역/하위 기능 계층 분리.
- [ ] 홈 역할 명확 및 Quick Start 최소화.
- [ ] 무지개 컬러/Gradient/Pill/과도한 Radius/Shadow/Hover scale 최소화.
- [ ] UI Catalog 단일화 완료.
### 기술/Git
- [ ] 프로젝트의 전체 verify/build 명령 통과.
- [ ] Runtime console error 없음.
- [ ] 원본 worktree 무변경.
- [ ] 변경이 신규 worktree에만 존재.
- [ ] Secret/.env/불필요 임시 파일 추가 없음.
- [ ] 최종 diff 검토 완료.

## 최종 보고서
`docs/ui-refactor/FINAL_CHECKLIST.md`
- [ ] 1단계 PASS
- [ ] 2단계 PASS
- [ ] 3단계 PASS
- [ ] 4단계 PASS
- [ ] 5단계 PASS
- [ ] 6단계 PASS
- [ ] 회귀 검증 결과
- [ ] 미해결 사항 명시
- [ ] 최종 판정: PASS / PARTIAL / FAIL
