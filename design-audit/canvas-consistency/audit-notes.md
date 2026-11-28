# Canvas zoom consistency audit

## Scope

- PDF compare
- File viewer
- Image result preview
- Print preflight visual review

## Unified interaction contract

- Range: 40% to 400%
- Step: 25%
- Percentage button: reset to 100%
- Pointer: Ctrl/Cmd + wheel zooms around the cursor
- Pan: drag the canvas after zooming above 100%
- Plain wheel: keeps normal scrolling behavior

## Visual review

The four work areas now share a neutral gray canvas, white document surface,
compact zoom controls, and a 100% default. Preflight keeps its page thumbnails
and issue inspector because they are necessary for review, while compare keeps
its dual-canvas layout. Those structural differences are task-specific rather
than a separate visual language.

## Verification

- TypeScript lint: passed
- Production build: passed
- Browser: viewer, compare, and preflight reached 400% and disabled further zoom
- Browser: percentage buttons reset to 100%
- Browser: drag-to-pan was confirmed on enlarged viewer and compare canvases
- Browser automation could not faithfully synthesize a physical Ctrl+wheel
  modifier gesture; the shared native wheel listener is covered by the common
  hook and should receive one final physical-device check.

## Evidence

- `03-compare-after.png`
- `04-viewer-after.png`
- `09-preflight-unified-400.png`
