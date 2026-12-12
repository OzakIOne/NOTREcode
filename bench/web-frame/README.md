# What a frame of the built web page costs

```sh
node bench/web-frame/frame.ts [--messages 2000] [--rounds 3] [--profile <dir>] [--minify]
```

Builds the page in production mode (unminified unless `--minify`, so a profile names its functions), seeds a scratch home
in `/tmp` over the SDK with one long thread (`--messages`, every third an agent step with a paragraph, a tool call and its
result) and one 30-message thread, starts `mao serve` from source on that home with `NOTRECODE_WEB_DIST` naming the build,
signs the owner in with a `web.login` link and drives Chromium with Playwright. One JSON line per interaction and round; no
timing assertion. [`bench/web-open`](../web-open/README.md) measures the first open and the heap on the dev entry; this one
measures the everyday interactions on the page people get.

| interaction          | actions | what it does                                                                  |
| -------------------- | ------- | ----------------------------------------------------------------------------- |
| `open-long-thread`   | 1       | click the long thread's sidebar row until its last message is in `#messages`  |
| `type-in-composer`   | 82      | type 41 characters 40 ms apart into the composer, then 41 Backspaces          |
| `scroll-long-thread` | 40      | 20 wheel-ups of 800 px and 20 wheel-downs over the timeline, one frame apart  |
| `open-palette`       | 1       | `Mod+K` until `#palette-input` is visible                                     |
| `type-in-palette`    | 5       | type `runs ` 40 ms apart into the palette                                     |
| `switch-thread`      | 2       | the short thread's row, then the long thread's, each until its rows are drawn |

| field                                          | what it is                                                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `taskMsPerAction`, `scriptMsPerAction`, …      | `Performance.getMetrics` deltas (TaskDuration, ScriptDuration, RecalcStyleDuration, LayoutDuration) ÷ actions  |
| `slowInputs` / `worstInputMs`                  | Event Timing interactions of 16 ms or more (input → next paint), and the longest                               |
| `longFrames` / `longestFrameMs` / `blockingMs` | `long-animation-frame` entries (over 50 ms) during the interaction                                             |
| `topSelfMs` (with `--profile`)                 | the top self-time functions of that interaction's CPU profile; the `.cpuprofile` and the build stay in `<dir>` |

`TaskDuration` counts every main-thread task, Playwright's input dispatch and the bench's own polling included, so compare
it between runs of this script, not with other numbers. The profiler roughly doubles it: take timings without `--profile`
and attributions with it. Event Timing rounds to 8 ms, so `16` is "the next frame".

## Measured 2026-12-06: the three fixes of roadmap row 23

Apple M4, macOS, Node 24.11.1, headless Chromium (Playwright), 5 000 messages, `--rounds 5`, no profiler; median of five
rounds (one for `open-long-thread`). Before is `qxsnllts` (this bench on `main`), after is the tip of the series.

| interaction          | task ms/action | script ms/action | style + layout ms | worst input |
| -------------------- | -------------- | ---------------- | ----------------- | ----------- |
| `open-long-thread`   | 232.7 → 175.5  | 37.5 → 37.0      | 18.1 → 17.2       | 96 → 40 ms  |
| `type-in-composer`   | 3.9 → 2.5      | 0.5 → 0.4        | 0.3 → 0.2         | 16 → 16 ms  |
| `scroll-long-thread` | 0.8 → 0.8      | 0.1 → 0.0        | 0 → 0             | —           |
| `open-palette`       | 33.5 → 46.4    | 10.9 → 12.1      | 0.9 → 2.1         | 16 → 16 ms  |
| `type-in-palette`    | 5.5 → 4.7      | 0.5 → 0.5        | 0.5 → 0.6         | 32 → 32 ms  |
| `switch-thread`      | 70.7 → 55.4    | 21.1 → 18.5      | 11.3 → 11.3       | 16 → 16 ms  |

The CPU profiles of the last round (`--profile`, same machine) say where the JavaScript went, in ms of samples:

| interaction        | JS before → after | what the profile led with before                                                                                       |
| ------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `type-in-composer` | 155.5 → 119.4     | the whole timeline redrawn per key: `itemView`, `actionsView`, `bareNodes` (markdown), `clockOf` under `Timeline.view` |
| `switch-thread`    | 101.8 → 87.4      | `Stamp.full` 8.8-10.6 ms and `Stamp.absolute` 3.3-5.7 ms, the top self-time functions: an ICU formatter per row        |
| `type-in-palette`  | 16.7 → 12.6       | `toolDescription`, `toolTitle`, `readableWords`: every operation's row rebuilt per key                                 |

1. **The timeline redrew on every composer keystroke.** `windowItems` slices a new array per call, so the thread view
   published new `items` to the timeline's channel on every draw and its identity check never held
   (`mqykztyk`). After it the timeline no longer appears in the composer's profile.
2. **Each stamp built ICU formatters.** `Date#toLocale*String` with options builds a formatter per call, three per row
   per draw; the timeline's divider had a second copy of the same clock. One `TextKit.clock`/`TextKit.fullDate` now keeps
   one `Intl.DateTimeFormat` per shape (`qwunqwmz`), and the stamps left the top of the switch profile.
3. **The palette rebuilt its operation rows per keystroke** (`wqoqkyuu`): they are kept per `tools.list` answer.

`open-palette` did not change with these (none touches it); its spread between runs (33-47 ms task) is the run-to-run
noise of a single action. Windowing holds: 2 000 and 5 000 messages cost the same per interaction, and scrolling 40 wheel
events costs under 0.1 ms of script each.

## What is left, by size

1. **A thread switch is the Effect UI patch** — `patch`/`patchElement`/`patchList` ~26 ms of 87 ms JS in the profile,
   the Effect runtime (`runLoop`, `evaluate`) most of the rest, no single app function above 5 ms: the timeline's 80 rows
   are replaced. The next cut is fewer nodes per row, not a cache.
2. **The shell root redraws on each composer keystroke** — the draft lives in the root model, so `region`, `panelView`,
   the dock and the slot views run per key (0.65 ms of JS a key on the M4). Moving the draft into the composer component
   removes it.
3. **Every palette open decodes `tools.list` again** (deliberate, so a newly exposed operation shows without a reload):
   `JSON.parse` and `Schema.Json`'s `isTree` 4-7 ms per open. A revision on the answer would let an unchanged list skip it.
4. **A palette keystroke paints two frames later** (Event Timing 32 ms) with 0.5 ms of script and 0.6 ms of style and
   layout: the time is in paint or raster, which these metrics do not split. Next measurement: a `devtools.timeline` trace.
