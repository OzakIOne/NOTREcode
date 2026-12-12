# Animated themes: why Koi Pond showed a glyph mosaic, and the contract (2026-12-06)

Owner round 37 item 9 (r37-img11 against img12–14): maocode's "Koi Pond" drew a tiled glyph mosaic, DSH's drew koi
swimming under WebGL water with lily pads and petals. The owner wants maocode to make animated themes like these, and
like DSH's dark glyph mosaic (img15).

## 1. Root cause, checked one suspect at a time

| Suspect                       | Finding                                                                                                                                                                                                                                                                                                                                         | Evidence                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Theme names                   | **The cause of the mosaic.** The owner's install has `web.theme.name: "koi-mosaic"` (read-only look at `~/.maocode/config.json`). Koi Mosaic is a different gallery theme: Claude Code's tiled SVG koi (glyphs `o : ; $ t`), offered right before Koi Pond with near-identical teal swatches. Koi Pond is the WebGL pond.                       | `plugins/themes/src/catalog.gen.ts`; Settings › Appearance cards (`views/theme-cards.ts`)    |
| Motion setting and default    | **Why even Koi Pond would not swim.** `web.theme.motion` was off unless set (the owner's config has none), so a picked Koi Pond showed koipond's still picture. DSH animates a backdrop by default (`sceneFrameRate` default 60, dshfiles `plugin-ui/src/theme/appearance.ts`).                                                                 | `theme-painter.ts` `theme.motion === true`                                                   |
| Frame rate                    | Koi Pond's own cap was 24 fps and its worker clamped every request to 30 (`Math.min(30, data.fps)`), a copy of dshfiles' pond worker, which clamps the same way: DSH's pond also draws at most 30 fps, whatever `sceneFrameRate` says.                                                                                                          | `vendor/dshfiles-stage/pond-worker.ts`; dshfiles `ui-styles/src/pond-worker.ts` @ `407c8cf6` |
| `prefers-reduced-motion`      | Honoured twice: the page passes `moving: false` and the stage's `watchMotion` pauses on a change. Not the cause (the owner's Mac does not ask for it as far as a screenshot shows: _unverified_).                                                                                                                                               | `theme-painter.ts`, `motion-gate.ts`                                                         |
| WebGL init and fallback       | The worker refuses a software renderer and lost contexts and keeps the still picture. Not the cause: on the bundled build the canvas draws (below).                                                                                                                                                                                             | headless Chromium, ANGLE Metal                                                               |
| The scene chunk in the bundle | **Loads.** The owner runs the bundled CLI (`apps/cli/dist`, `node apps/cli/build.ts --no-binaries`). A scratch home served from the same build (`5f9c355e`) answered `koi-pond-*.js`, `pond-motion-*.js` and `pond-worker-*.js` with 200 `text/javascript`, started the worker, and drew the canvas over the still picture. No silent fallback. | Playwright probe against `mao serve --port 0` on a scratch `NOTRECODE_HOME`; console clean   |

So the glyph mosaic was a theme choice (Koi Mosaic), and Koi Pond itself only lacked a default: motion off, a 24 fps
cap. Nothing failed silently.

## 2. References

| Product                                   | What it does                                                                                                                                                                                                                                           | Taken                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| DSH + dshfiles (`ui-styles`)              | A backdrop is a scene id; the pond and the compiled SVG scenes each run in a worker on an `OffscreenCanvas`, paused when the tab is hidden or unfocused or reduced motion is asked, with a still image under the canvas; frame rate 0–120, default 60. | The worker split, the pause rule, the still picture under the canvas, 60 as the default. Ported (MIT). |
| Claude Code `theme-examples` (Night Reef) | A theme is one self-contained animated SVG with a reduced-motion rest.                                                                                                                                                                                 | Night Reef's palette, glyphs, maps and laps for Glyph Reef (Apache-2.0).                               |
| Wallpaper Engine _(recall)_               | A wallpaper declares its type (scene, web, video) and the app owns playback: an FPS limit, pausing when another app is fullscreen or on battery, a still preview.                                                                                      | A theme declares its frame budget as data; the host owns pausing and the cap.                          |
| macOS dynamic wallpaper _(recall)_        | A still image per time of day, no motion budget at all.                                                                                                                                                                                                | Skipped: the owner asked for motion.                                                                   |

## 3. What maocode does now

1. A theme scheme's decoration declares `animation: { fps }` (1–120), its frame budget (`@maocode/runtime-contracts/ui`).
   The person's frame rate beside Motion lowers it, never raises it.
2. An animated theme picked moves unless `web.theme.motion` is `false` or the system asks for reduced motion.
3. `defineAnimatedTheme` (page) and `serveThemeScene` (worker), in `@maocode/web-plugin`, own the lazy scene, the canvas
   and its size, frames paced to the display and capped at the budget, a clock that stops while paused, `2d` or
   `webgl2` with software WebGL refused, and the still picture on any failure. `docs/guide/animated-themes.md`.
4. Koi Pond declares 60; Glyph Reef (Canvas 2D, Night Reef drawn live) is the second example.

Measured on the bundled CLI, M4, headless Chromium (ANGLE Metal), 1280×800 @2x, 10 s CDP trace, frames counted as the
worker's `OffscreenCanvas::PushFrame`:

| Run                        | fps  | p95 frame | worker | GPU process | page main |
| -------------------------- | ---- | --------- | ------ | ----------- | --------- |
| Koi Pond before (24 cap)   | 22.6 | 5.6 ms    | 22 %   | 52 %        | 4 %       |
| Koi Pond after (60)        | 60.1 | 3.1 ms    | 16 %   | 34 %        | 3 %       |
| Glyph Reef desktop         | 60.1 | 0.6 ms    | 3.5 %  | 9 %         | 3 %       |
| Glyph Reef phone (390×844) | 60.2 | 0.3 ms    | 3.4 %  | 8 %         | 4 %       |
| Koi Pond, tab hidden       | 0    | n/a       | 0      | 0           | 3 %       |
| Koi Pond, reduced motion   | 0    | n/a       | none   | 0           | 3 %       |

## 4. Left open

1. Theme cards show only swatches, so Koi Mosaic and Koi Pond look alike in the picker: a card with the still picture
   and a moving mark (`plans/31-deferred.md`, OPEN).
2. The SVG sprite scenes keep their own worker protocol (`plans/31-deferred.md`, DEFERRED).
3. A side-by-side capture against the owner's live DSH page was not taken (its GUI needs his login); img12–14 are the
   reference.
