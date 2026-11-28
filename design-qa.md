# Viewer unification design QA

- Reference implementation: `src/features/illustrator/IllustratorViewerTab.tsx`
- Reference screenshot: `design-audit/canvas-size-comparison/03-viewer-100.png`
- Reviewed implementation: `src/features/preflight/PreflightVisualReview.tsx`
- Default-state screenshot: `design-audit/viewer-unification/03-preflight-unified-final.png`
- Focus-mode screenshot: `design-audit/viewer-unification/04-preflight-focus-final.png`
- Viewport: 1392 x 912 CSS px, device pixel ratio 1
- Test state: local preflight result, PDF page 1, 100% zoom, page rail hidden, finding inspector visible

## Visual comparison

The existing general file viewer was selected as the product reference because its 48 px toolbar and edge-to-edge canvas use the available workspace most efficiently. The preflight visual review now follows the same structure: global header, one compact workspace toolbar, neutral canvas, and white document surface.

- Toolbar: both viewers use `WorkspaceToolbar`, giving the same 48 px height, border, background, and control density.
- Canvas: both begin at y=104 and use the remaining 808 px of a 912 px-tall window.
- Width: the default review canvas is 1088 px wide while retaining the 304 px finding inspector. Focus mode expands the canvas to the full 1392 px width.
- Spacing: the visual review removes the former 16 px outer workspace padding; upload, setup, and list views retain their existing padding.
- Color and typography: existing GANI FLOW semantic tokens, Korean sans stack, weights, borders, and radii are preserved.
- Document fidelity: the PDF page is rendered from the uploaded source. No image or icon substitute is used.

## Interaction verification

- Page rail can be independently opened and closed.
- Finding inspector can be independently opened and closed.
- Focus mode hides both side panels and expands the canvas to the entire workspace width.
- Restoring panels returns to the review layout.
- Zoom buttons update 100% to 125%; reset returns to 100%.
- The shared `useCanvasPanZoom` contract keeps 40-400% limits, 25% steps, Ctrl/Cmd + wheel zoom, and drag-to-pan consistent with the other canvases.
- The final browser state was restored to 100%, page rail hidden, and finding inspector visible.
- Browser console errors and warnings: none.

## Comparison history

- Before: the preflight canvas measured 910 x 622 px at this viewport, with a duplicate page header, fixed-height content, and permanently visible side panels.
- Intermediate: full-height flex layout increased the canvas to 1056 x 768 px, but the toolbar and outer padding still differed from the general viewer.
- Final: common 48 px toolbar and edge-to-edge visual mode increased the default canvas to 1088 x 808 px. Focus mode provides 1392 x 808 px.

## Findings

No actionable P0, P1, or P2 visual or interaction differences remain for the reviewed desktop state.

final result: passed

---

# Preflight detail option 1 design QA

- Selected reference: `C:/Users/kkh53/.codex/generated_images/01a00fef-01a5-7c31-86ed-fed323b3c2a6/exec-1a9d7972-faf7-4a5d-82cc-f9cf859ad0e8.png`
- Reviewed implementation: `src/features/preflight/PreflightVisualReview.tsx`
- Implementation screenshot: `tmp/design-qa-preflight-detail/implementation.png`
- Side-by-side comparison: `tmp/design-qa-preflight-detail/comparison.png`
- Viewport: 1134 x 1387 CSS px, device pixel ratio 1
- Test state: generated local PDF, PDF page 1, 2 findings, 100% zoom, page rail hidden, inspector visible

## Visual comparison

- The inspector preserves the selected option's hierarchy: current position and completion first, correction title second, then red current value, directional arrow, and green corrected value.
- The inspector is displayed beside the document from the `lg` breakpoint and uses a 420 px desktop column, so the reference layout remains side-by-side at the reviewed viewport.
- The close action is labeled `상세 접기` in the inspector header. When closed, the toolbar exposes a labeled `검수 상세` reopen action.
- The location notice and decision actions use existing GANI FLOW semantic colors, typography, icons, borders, and radii instead of introducing a second visual system.
- The previous/next navigator is separated from the scrollable detail content and remains fixed at the inspector bottom.

## Interaction and clipping verification

- `다음 문제` moved the detail from 1/2 at 50% to 2/2 at 100%.
- `상세 접기` removed the inspector and exposed `검수 상세 펼치기`; reopening restored the selected item and footer.
- `이전 문제` returned to the first finding.
- At 1134 x 1387, both `상세 접기` and `다음 문제` were fully inside the viewport. The next button rectangle ended at x=1118 and y=1373, within the 1134 x 1387 viewport.
- PDF text corrections render as proportional underlines; the test showed both markers aligned to their actual text rather than tall region boxes.
- TypeScript check, preflight verification, finding presentation verification, and production build passed.

## Findings

No actionable P0, P1, or P2 visual, clipping, or core-interaction issues remain in the reviewed state.

final result: passed
