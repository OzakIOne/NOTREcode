# One scene in all four phone/desktop theme cells: captures

The scene viewer (`apps/web/sandbox/`, `plans/sandbox.md` §5B, VISION §16.21) draws a plugin's real island from a scene's
declarations. The canonical capture runner records one PNG per declared scene, at its declared viewport, in dark
(`scene-captures.system.test.ts`). This directory is the matched matrix beside it: **one** scene, taken from the scene
index by id, in the four cells a person can compare — 1280 and 390, light and dark — so two pictures of the same scene
differ by the viewport and the theme alone.

The scene is `health-populated`, the Health island's populated state (`plugins/observability/ui/scenes.ts`): two
background failures, one of them recovered, with the doctor's report beside them. It is a declared desktop scene at
1280 (its own cell) and deliberately re-framed at 390 (the phone cell of the same scene, not the `health-phone`
declaration).

| File                                    | Viewport | Scheme | Link                                                  |
| --------------------------------------- | -------- | ------ | ----------------------------------------------------- |
| `scene-health-populated-1280-light.png` | 1280×800 | light  | `/?scene=health-populated&viewport=1280&scheme=light` |
| `scene-health-populated-1280-dark.png`  | 1280×800 | dark   | `/?scene=health-populated&viewport=1280&scheme=dark`  |
| `scene-health-populated-390-light.png`  | 390×844  | light  | `/?scene=health-populated&viewport=390&scheme=light`  |
| `scene-health-populated-390-dark.png`   | 390×844  | dark   | `/?scene=health-populated&viewport=390&scheme=dark`   |

A 1280 picture is the page; a 390 picture is clipped to the island's own box (`[data-scene-island]`), which is why the
two phone cells are island-sized rather than 390 × 844.

## What produced them

`apps/web/test/scene-matched-matrix.system.test.ts`, driving the viewer built and served in memory by `serveSandbox()`:

1. `matrixCells('health-populated')` builds the four links from the scene id alone, and `matrixFile` names each picture
   here — so the scene id is the same in every cell, and the canonical per-scene capture keeps its own name and path.
2. Each cell opens its link, waits until the scene's own state is drawn (`sceneReady`) and until the island marker
   `[data-scene-island="health-populated"]` is attached, then reads `#scene-frame[data-scene]`,
   `#scene-frame[data-viewport]` and the page's `data-scheme`: the frame still names the one scene, at the cell's
   viewport, and the page painted the cell's scheme.
3. Each light/dark pair of a viewport must differ in pixels, and the light cell must read brighter than its dark pair —
   a theme that did not paint fails the test instead of shipping two identical pictures.

Re-record after the island changes:

```sh
NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run --project system apps/web/test/scene-matched-matrix.system.test.ts
```

Without `NOTRECODE_SCREENSHOTS=1` the test proves the same four cells and writes nothing: a capture is evidence, not a
build output, and the writer keeps a committed PNG whose pixels did not change.

## What this is not

Controlled evidence, not a product preference: nothing here adds a light-mode default, a per-scene theme setting, or a
second canonical capture — the matrix is opt-in, writes only this directory, and leaves the declared viewport and scheme
of every scene exactly as they were. It also says nothing about a physical device: the "phone" cell is a 390 × 844
browser viewport, and touch, safe areas and device pixels are proven elsewhere.
