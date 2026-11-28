# Step 05 — Visual System 정리

## 1. 변경 목적
홈과 전역 Shell에서 생성형 AI SaaS처럼 보이던 과한 보라색 강조, Glow, Pill, 큰 Radius/Shadow를 줄이고 파일 작업 도구에 가까운 중립적 UI로 정리했다.

## 2. 주요 변경 파일
- `src/features/home/AssistantConversation.tsx`
- `src/ui/shell/GlobalSidebar.tsx`
- `src/ui/shell/AppShell.tsx`
- `src/index.css`
- `src/App.tsx`

## 3. 실제 변경
- 홈 입력 영역을 neutral border/surface 중심으로 조정했다.
- 불필요한 Sparkles 장식과 보라색 Glow/강한 Shadow를 축소했다.
- 추천 명령은 과도한 Pill 강조 대신 보조 액션 수준으로 낮췄다.
- Sidebar 선택 상태는 하나의 일관된 active 표현으로 통일했다.
- 장식보다 Divider, Row, Workspace 구조가 우선되도록 정리했다.
- 상태를 의미하는 Success/Warning/Error 계열은 기존 의미 체계를 유지했다.

## 4. 보존한 기능
기능 페이지의 복잡한 편집 UI와 상태 의미 색상은 무리하게 일괄 변경하지 않았다. 작업 기능/버튼/상태/진행 UI의 동작을 보존했다.

## 5. 검증
- `npm run lint` — PASS
- `npm run build` — PASS
- `npm run verify` — PASS

## 6. 시각 검증
실제 Chrome 캡처 생성:
- `.chatgpt2codex/final-home-1440.png`
- `.chatgpt2codex/final-home-1100.png`
- `.chatgpt2codex/final-home-900.png`
- `.chatgpt2codex/final-merge.png`
- `.chatgpt2codex/final-compare.png`
- `.chatgpt2codex/final-images.png`
- `.chatgpt2codex/final-gif.png`

900/1100/1440px 홈 모두 viewport 너비와 scrollWidth가 동일해 수평 overflow가 없었다.

## 7. 발견 문제와 수정
초기 홈 입력부에 보라색 border/ring/shadow가 중첩되어 있었고 추천 버튼도 pill + shadow 형태였다. 이를 neutral surface와 작은 radius 중심으로 완화했다.

## 8. 남은 위험
Compare/GIF/Preflight 같은 고밀도 기능 화면에는 기존 기능 고유의 색상과 일부 강한 시각 표현이 남아 있다. 이번 목표는 전역 Shell/Home의 제품 언어 통일이며 기능별 상세 리디자인은 별도 범위로 남긴다.

## 9. 단계 판정
**PASS**
