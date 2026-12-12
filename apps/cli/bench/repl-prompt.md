# repl-prompt: what the prompt no longer waits for

The numbers behind `apps/cli/test/repl-prompt-lazy.test.ts`, which proves the boundary: `commands/repl.ts` statically
imports neither `@maocode/runtime` nor `../runtime.ts`, and the boot starts from the first prompt (or from the first call a
resumed session makes ahead of it). See also `plans/03-harness.md` "Performance budgets" and
`bench/tti/README.md` (startup measured end to end, 2026-11-30).

## What is measured

`mao repl`'s first prompt on a real terminal — the line a person waits for — and, beside it, two things wall time cannot
tell apart from a busy machine:

- the **static module graph of the prompt path**: the modules a bundle of `commands/repl.ts` parses before the loop can
  write anything. This is the claim the test asserts; it has no clock in it.
- **time to the first `/status` answer**, typed at that prompt: the guard that the boot did not slip behind a keystroke
  into a stall. The boot ran concurrently with the prompt before this change and runs from the prompt after it, so this
  row must not move.

## Method

Machine: AMD Ryzen 5 2600 (12 threads), CachyOS, Node v24.21.0, on a host other agents share: one-minute load recorded
next to every row (7–14 during the comparable rounds, 19 in the first, discarded as a rerun). Fresh `NOTRECODE_HOME` and
project per sample, `NOTRECODE_SHARED_SERVER=off`, a real pty (`python3`'s `pty.openpty`), warm OS caches.

Two builds, `node apps/cli/build.ts --no-binaries --out-dir <dist>`: **before** at `origin/main` `3be31dd6`, **after** at
this branch's tip. Rows alternate before/after inside one round, five samples each
(`node bench/tti/cli.ts <dist>/mao.mjs 5`), so drift between rounds cannot land on one side only. The graph accounting
reads the same two dists directly: the chunk holding `commands/repl.ts`, then every chunk it imports statically,
transitively.

## The module graph: 114 → 37 modules, 1 646 → 1 141 KiB

`chunks/repl-<hash>.mjs` is the chunk that carries `commands/repl.ts`. Its static closure:

| Side     | Modules | KiB parsed before the prompt | Imports the CLI runtime chunk (`runtime-<hash>.mjs`) |
| -------- | ------: | ---------------------------: | ---------------------------------------------------- |
| `before` |     114 |                        1 646 | yes                                                  |
| `after`  |      37 |                        1 141 | no — `setting-<hash>.mjs` instead                    |

That is 77 modules and 505 KiB (−31 %) the REPL no longer parses to draw `mao › `. What replaced the runtime chunk in
that graph is the settings module: the installation home now comes from `installationHome` fed `NOTRECODE_HOME`/`HOME`,
which is a rule about two environment variables and needs no runtime to answer.

## The prompt, two paired rounds (medians of five, ms)

| Round (load) | Side     | `mao repl` prompt   | `mao --help` |
| ------------ | -------- | ------------------- | ------------ |
| 1 (7.0–7.3)  | `before` | 430.5 (420–443)     | 433.4        |
| 1 (7.0–7.3)  | `after`  | **406.1** (405–458) | 441.0        |
| 2 (6.8–6.9)  | `before` | 461.8 (436–485)     | 439.8        |
| 2 (6.8–6.9)  | `after`  | **443.2** (414–461) | 576.0        |

Paired per round, the prompt moved −24 ms and −19 ms: −4 to −6 %, and the `after` prompt is at or below `mao --help` in
both rounds (the second round's `--help` is an outlier at 576 ms against 440 in the round before it — the host drifts by
±40 % between invocations, which is why the rounds are paired and the graph is the number that carries the claim).

## Why the wall clock moves less than the profile suggested

The profile that motivated this order put the runtime chunk graph at 220 → 351 ms of a 484 ms prompt, under load 16.4.
The module graph here says why that cost does not all come back: `chunks/start-<hash>.mjs` — the dispatcher every command
loads first — statically reaches **973 KiB in both builds**, because `apps/cli/src/cli.ts` imports `../runtime.ts`, which
imports the runtime barrel. So the barrel and its plugins are parsed before any command runs, whatever the REPL does on
top; what this change removes is the REPL's _second_ set of it (the generated-command plan, the boot's own graph) and,
more importantly, the ordering: nothing the runtime owns is evaluated until a prompt exists or a call needs it.

The floor the prompt still pays is therefore the dispatcher's, which is `cli.ts`'s own work (batch O3–O5 and B18), not
this order's — the order's Own list stops at `commands/repl.ts`.

## Sources: not separable on this host

`apps/cli/src/main.ts`, five samples per side, `bench/tti/cli.ts`:

| Side     | `mao repl` prompt     | Load |
| -------- | --------------------- | ---- |
| `before` | 1 111.8 (1 099–1 320) | 6.9  |
| `after`  | 1 186.3 (1 095–1 363) | 7.3  |
| `after`  | 1 348.8 (1 175–1 413) | 7.3  |

The three medians span 237 ms with heavily overlapping ranges: on this host, a source run's prompt is dominated by
type-stripping the same eager graph described above, and the drift between invocations is larger than the change. The
sources row is reported as **not measured** beyond that; no budget claim rests on it.

## `/status` after the prompt: unchanged

Typed at the prompt, timed to the `approvals` line of its answer, five samples per side (load 13–14):

| Side     | `mao repl` prompt → `/status` answer | Median |
| -------- | ------------------------------------ | -----: |
| `before` | 573, 649, 716, 759, 884 ms           |    716 |
| `after`  | 687, 707, 726, 726, 871 ms           |    726 |

+10 ms median, inside the ±50 ms the target allowed: the boot already overlapped the prompt, and it still does.
