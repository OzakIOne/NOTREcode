# What an animated theme's frames cost

```sh
node verification/src/scratch/main.ts up                      # prints the web url
node verification/src/scratch/main.ts notre -- config set web.theme '{"mode":"light","name":"koi-mosaic"}'
node verification/bench/theme-frames/frames.ts --url <web url> [--gpu] [--cpu 4] [--width 390 --height 844 --dpr 3] [--shot f.png]
```

Opens the page the scratch instance serves at the given window, lets the theme's decoration settle for 3 s, records a
Chromium trace (`--seconds`, default 6) and prints one JSON line: frames a second (the scene worker's
`OffscreenCanvas::PushFrame` commits), the median and p95 gap between frames, the canvas's pixel size and the share of a
core the scene worker, the page's main thread and the GPU process were busy. No assertion: the numbers go in the change
description and in `plugins/themes/README.md`.

| profile    | flags                                                      | stands for                                                                           |
| ---------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `software` | none: Playwright's Chromium draws on SwiftShader           | Chrome on Linux with 2D canvas or GPU blocklisted (the owner's builder-linux Chrome) |
| `gpu`      | `--gpu`: ANGLE Metal on macOS, blocklist ignored elsewhere | a desktop with a working GPU                                                         |
| `… cpu×4`  | `--cpu 4`: DevTools CPU throttling                         | a slow CPU; it throttles the page's main thread, not the scene's worker              |

A scene whose CSS animations step (`steps()`: Departure Board, Braille Stars, Dither Dunes, Teletext Clouds, Halftone)
commits only when a step changes, so its frame rate is below the budget by design; read its p95 gap with that in mind.
Koi Pond refuses software WebGL by design, so it draws 0 frames (its still picture) on the `software` profile.
