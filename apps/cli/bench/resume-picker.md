# resume-picker: what the resume picker costs on the three REPL boots

The numbers behind `apps/cli/test/resume-picker-lazy.system.test.ts`, which proves the boundary: `repl-loop.ts` imports
`thread-picker.ts` only for `mao repl --resume` with no id on a terminal. See also plans/03-harness.md "Performance
budgets" and VISION 13.20.

## What is measured

Three boots of one production bundle, each timed from `exec` to the line a person waits for, and each counted by the
chunks Node compiled for that process:

1. `mao repl` — no resume at all; the line is the prompt `mao › `.
2. `mao repl --resume <id>` — that thread opened directly; the line is its prompt `mao <id8> › `.
3. `mao repl --resume` — the picker; the line is the frame's key hint, since the prompt only comes after a choice.

The chunk count is the point, not the milliseconds: `thread-picker` is the one module the picker path may load and the
other two may not. A wall-clock medians table alone cannot tell "the picker loaded" from "the installation was busy".

## Method

Machine: Apple M1 Pro, macOS 26.5.1, Node v24.21.0 (`fnm`). One-minute load 4.00–7.24 during the runs (`uptime`, next to
each row): the machine runs other agents, so wall time is load-bound and the medians are not a latency claim.

One build serves every run — `node apps/cli/build.ts --no-binaries --no-web --out-dir <dist>` — because the boundary is a
bundling decision: a source-level `import()` says nothing about which chunk Node evaluates. A **fresh `NOTRECODE_HOME`** and
an empty project, two seeded threads (`threads new`), one message each (`op run messages.send`), all through the same
bundle. Every run is a real terminal (`python3`'s `pty.fork`), so `stdinIsTerminal` is true and the picker path exists at
all. `NODE_V8_COVERAGE=<dir>` is set per run and the dump is read after the process exits: V8 writes it on a clean exit, so
each run is left with the keys a person actually types (`Ctrl-D`, and `Esc` then `Ctrl-D` for the picker).

The parent measures wall time to the needle; five runs per path, alternating nothing (each path in sequence), one dump per
run for the chunk set.

## 2026-11-30 07:51, load 4.00–7.24

Build `1ce0d2b2` + the picker-lazy work, `--no-web --no-binaries`, 498 emitted chunks.

| Boot                     | Wall to the waited-for line (ms), 5 runs | Median | Chunks compiled |
| ------------------------ | ---------------------------------------- | -----: | --------------: |
| `mao repl`               | 276, 276, 274, 273, 326                  |    276 |             266 |
| `mao repl --resume <id>` | 784, 626, 850, 608, 570                  |    626 |             266 |
| `mao repl --resume`      | 555, 709, 593, 514, 510                  |    555 |             267 |

The picker path compiles exactly one chunk more than a plain boot, and it is the picker's:
`chunks/thread-picker-<hash>.mjs`. `--resume <id>` compiles none: the same 266 as `mao repl`, because opening a thread
prints its messages instead of a screen.

The rename-and-merge case is why the test reads the chunk that holds the picker's own text rather than a chunk name. With
a **static** `import` of `thread-picker.ts` added to `repl-loop.ts` (the temporary mutation the test's red proves), the
module merges into `chunks/repl-loop-<hash>.mjs` and the plain boot compiles 267 chunks — one more than before, from a
boot that never shows the picker.

## Samples

`mao repl` (nothing resumed):

    maocode REPL · new thread with your first message · /help for commands · Ctrl-D to leave
    mao ›

`mao repl --resume <id>` (the thread opened directly):

    [thread b979ee55-167f-4999-8c20-b6ae44185801: First seeded thread]
    human: the first thread says hello
    maocode REPL · thread b979ee55-167f-4999-8c20-b6ae44185801 · /help for commands · Ctrl-D to leave
    mao b979ee55 ›

`mao repl --resume` (the picker frame, then Esc):

    resume a thread in /tmp/kk2-bench/project
    > 1. now   Second seeded thread
         the second thread says hello
      2. now   First seeded thread
         the first thread says hello
    up/down or 1-2 pick · Enter resumes · Esc cancels
    [no thread picked: starting a new thread]

## Limits

- Wall time here is **load-bound** (one-minute load 4–7 on a shared machine, five runs): read it as "the picker adds no
  visible pause", never as a startup budget. The budget lives in plans/03-harness.md and is proven by counts, not clocks.
- Chunk counts are a per-process set from one V8 dump: a chunk loaded lazily _after_ the line was read (a slash command,
  `/status`) counts too. These three runs only reach a prompt.
- The picker path is timed to its frame's key hint, not to a prompt: after a choice it prints history and a prompt, so its
  row and `--resume <id>`'s are not the same quantity.
- `NOTRECODE_BOOT_TRACE=1` is not used here. It counts boot phases and plugin setups; it says nothing about which module a
  command evaluates, which is what this boundary is about.
- These samples are evidence, not pass criteria: the system test asserts chunk membership and the picker's frame, never a
  duration.

## Repeat

    dist=/tmp/kk2-dist
    node apps/cli/build.ts --no-binaries --no-web --out-dir $dist
    home=/tmp/kk2-home; work=/tmp/kk2-work; rm -rf $home $work /tmp/kk2-cov*; mkdir -p $home $work
    export NOTRECODE_HOME=$home NOTRECODE_PROJECT=$work NOTRECODE_SHARED_SERVER=off
    id=$(node $dist/mao.mjs threads new "First seeded thread" --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
    node $dist/mao.mjs threads new "Second seeded thread"
    node $dist/mao.mjs op run messages.send "{\"thread\":\"$id\",\"parts\":[{\"_tag\":\"Text\",\"text\":\"the first thread says hello\"}]}"

Then, per path, in a pty with `NODE_V8_COVERAGE=/tmp/kk2-cov-<path>`: start `node $dist/mao.mjs repl …` under
`python3 -c 'import os,pty; pty.spawn(["/bin/sh","-c","exec node '"$dist"'/mao.mjs repl"])'`, timestamp the line you wait
for, type `Ctrl-D` (and `Esc` first for the picker), and count the distinct `file://` URLs under `/chunks/` in the dump V8
wrote at exit. `apps/cli/bench/lazy-boot/README.md#loaded-module-count` has the same trick with a load hook instead of
coverage.
