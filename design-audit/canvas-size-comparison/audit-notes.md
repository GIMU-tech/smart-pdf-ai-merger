# Canvas size comparison

Viewport: 1392 x 912

## Measurements at 100%

| Surface | Visible canvas width | Visible canvas height | Canvas top |
| --- | ---: | ---: | ---: |
| Preflight visual review | 910px | 622px | 201px |
| General viewer | 1392px | 808px | 104px |
| PDF compare, each pane | 631px | 770px | 116.5px |

## Findings

- The preflight review canvas uses only about 65% of the general viewer width
  and 77% of its height.
- The 124px page rail and 320px issue inspector reduce the central canvas width.
- The preflight page header plus its own toolbar pushes the canvas about 97px
  lower than the general viewer.
- The visual-review section has a 680px minimum height but does not flex to fill
  the remaining application height, leaving unused space below it.
- Compared with one PDF compare pane, the preflight canvas is wider, but its
  shorter height and surrounding side panels make the document feel smaller.

## Recommended direction

1. Make visual review fill the remaining application height.
2. Use a compact visual-review header.
3. Add collapsible page and issue panels, with a focused-canvas mode that can
   use almost the full width.
4. Keep 100% as the default; solve the size issue through layout rather than a
   different default zoom.

## Evidence

- `02-preflight-100.png`
- `03-viewer-100.png`
- `04-compare-100.png`
