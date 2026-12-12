# Tool timing: running and settled captures

The turn footer's tool timing (`timeline.tool.meta`, `plugins/agent-loop/ui/tool-meta.js`) on the real app, one
scratch fixture, eight cells: the four below, each captured while its call is still out and again once it returned.
What they prove is the visible state plans/17 AD4 names: `<clock> · running` beside a row whose call has not come
back, `<clock> · <duration>` once it has, and exactly one turn footer under the finished turn.

| File                           | Viewport | Scheme | Seed                                               | Held on                                                 | Settled on                                                 |
| ------------------------------ | -------- | ------ | -------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| `desktop-light-01-running.png` | 1280×800 | light  | one agent turn calling `g2.hold`, gate file absent | `[data-tool-timing="running"]`, `09:51:45 AM · running` | —                                                          |
| `desktop-light-02-settled.png` | 1280×800 | light  | the same call, gate file written                   | —                                                       | `09:51:45 AM · 536ms`, one footer `1 other tool call · 1s` |
| `desktop-dark-01-running.png`  | 1280×800 | dark   | the same                                           | the same                                                | —                                                          |
| `desktop-dark-02-settled.png`  | 1280×800 | dark   | the same                                           | —                                                       | the same kind of label and footer                          |
| `phone-light-01-running.png`   | 390×844  | light  | the same, touch                                    | `09:51:56 AM · running`, inside the column              | —                                                          |
| `phone-light-02-settled.png`   | 390×844  | light  | the same                                           | —                                                       | the label and the footer at 390 px                         |
| `phone-dark-01-running.png`    | 390×844  | dark   | the same, touch                                    | the same                                                | —                                                          |
| `phone-dark-02-settled.png`    | 390×844  | dark   | the same                                           | —                                                       | the same                                                   |

Shot by `apps/web/test/tool-timing-live.system.test.ts`, which holds the call itself: the scripted model calls the
scratch tool in `apps/web/test/fixtures/g2-held-tool.ts` (loaded through `NOTRECODE_WEB_PLUGINS`), and that tool answers
only once the test writes the file named by `NOTRECODE_G2_GATE`. No sleep decides when the running state is captured —
the label does. Refresh them with:

```sh
NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run --project system apps/web/test/tool-timing-live.system.test.ts
```

The same file's second case runs that fixture with `NOTRECODE_G2_HIDE_TIMING=1`, which filters the timing slot item out
of `ui.contributions`: the row is drawn, running, with no timing beside it and the footer still there, so the running
assertion is not vacuous.

The clock the label starts with is the run journal's start of the call, and the duration is the journal's span: these
captures prove the two states are drawn, not how precise the numbers are.
