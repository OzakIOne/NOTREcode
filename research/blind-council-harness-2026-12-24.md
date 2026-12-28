# Blind council: what would make NOTREcode much faster, lighter and better? (2026-12-24)

**No package and no rewrite gives 10x. The reads produced ten ideas worth keeping: three small fixes are written, one
setting was tried and saves about 60 MB per Claude session, two were measured before any design, and four are work
items. The measurement changed one of them: the server freezes mostly on reads that miss the disk cache and on its own
archive sweeps, not on every SQLite read.**

Snapshot: main `28440b9846f4`, renamed "Harness X", minus plans and agent files. Five seats, all Opus 5.6 through the
official CLI, read-only. Every claim was then checked in the code. The answers, the prompts and the claim table are in
`.tmp/council/2026-12-23/blind/`.

| Seat | Question                                                                     |
| ---- | ---------------------------------------------------------------------------- |
| A, B | Which package, rewrite or design gives a large gain (same prompt, two seats) |
| C    | Which missing behaviour matters most to a person running many agents         |
| D    | A rebuild that is 100x better, argued, attacked, then revised                |
| E    | Where the server and the page waste work today                               |

Weak evidence: every seat is the same model, so their agreement says little. The seats could see the account's email
address. E did not review bundle size or test time.

## Verdicts

| #   | Idea                                                                                 | Verdict                                                                            |
| --- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| 1   | Claude sessions use the running server for their tools (`mcpGatewayTransport: http`) | Tried, works, and the default since 2026-12-24 (`stdio` turns it off), see below   |
| 2   | Slow SQLite reads off the server's main thread                                       | Measured. Start with the archive sweeps, not a general read pool                   |
| 3   | Sidebar counts update only what changed                                              | Measured. Worth doing after 2; the run reads come first, not the unread query      |
| 4   | Hash the prompt history once per step                                                | Written                                                                            |
| 5   | Idle terminals are read less often                                                   | Written: 416 log reads in a quiet minute instead of 3,750 (calculated by its test) |
| 6   | A bad search pattern cannot freeze the server                                        | Written: such a pattern runs in a child process killed after 20 s                  |
| 7   | One memory budget for agents, language servers and builds                            | Work item `^4yactw59`                                                              |
| 8   | Safer defaults for many agents                                                       | Work item `^7vwzz5rv`                                                              |
| 9   | Detect a project's setup and checks                                                  | Work item `^2fqpzjqg`                                                              |
| 10  | Warn when two active threads edit the same file                                      | Work item `^59qx6ggv`                                                              |

The work items are in [runtime hardening](../plans/work/runtime-hardening.md) and [weekly friction](../plans/work/weekly-friction.md).

## Rejected, or already done

- **A Go or Rust core.** Already rejected ([plans/14](../plans/14-gap-audit.md)): native code only for a measured
  bottleneck. Seat D started from a Rust plan and withdrew it: the Claude processes, language servers and compilers hold
  most of the memory, and the model takes most of the time. Its honest range is 1.2-2.5x per item (opinion).
- **Batching the database insert of each streamed piece.** At most 1.16x CPU (calculated from
  `packages/events-bus/bench/README.md`), and it changes what survives a crash.
- **Host panel polls only while visible; each event encoded once for all watchers.** Both already work that way.
- **Batching live text on the page.** Already adopted as HP6 ([plans/15](../plans/15-inspiration.md)), not built. Not a
  new idea.
- **ripgrep.** Not rejected, not adopted: "5-20x faster" is an opinion nobody timed. The freeze was the real problem.

## 1. Tools through the running server

Scratch installations on cachyos (12 cores, 15 GB, load 28-37 from other work), Claude Code 2.1.346, an offline stand-in
for the model, so no account was used. Seven warm sessions per mode. The table is run 1.

|                                                                      | Helper per session (today)                          | Running server                                     |
| -------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------- |
| Helper processes                                                     | 494 MB (70.6 each)                                  | none                                               |
| Keepers                                                              | 30.1 MB each                                        | 43.8 MB each                                       |
| Server                                                               | 215 MB                                              | 225 MB                                             |
| Total                                                                | 1,203 MB                                            | 780 MB                                             |
| Tool calls before any restart                                        | 11 of 11 worked                                     | 11 of 11 worked                                    |
| Planned restart in the middle of a turn                              | turn and call finished                              | turn and call finished                             |
| Server killed, back on the same port after 20 s, call made meanwhile | **call failed** ("did not answer"), session went on | **call waited and worked**                         |
| Server killed, back on another port, call made meanwhile             | call failed                                         | call failed after 45 s, and said it was never sent |

Totals of three runs, all on the bundled CLI:

| Run | Helper per session | Running server | Call made while the server was killed   |
| --- | ------------------ | -------------- | --------------------------------------- |
| 1   | 1,203 MB           | 780 MB         | helper failed, server waited and worked |
| 2   | 1,160 MB           | 829 MB         | helper failed, server waited and worked |
| 3   | 1,181 MB           | 821 MB         | helper failed, server waited and worked |

Mean: 371 MB less for seven sessions, 53 MB each. The failed helper sessions worked again on their next call.

Server gone for 69 s, longer than the 45 s a call waits: the call said that it was never sent, and the next call of the
same Claude Code process worked.

A call already running when its server is killed, and a session started with no server up, are covered by
`plugins/agent-runtimes/test/keeper-mcp.system.test.ts` with a stand-in for Claude Code. Not tested: Codex and OpenCode
(they keep the helper), other Claude Code versions, macOS.

## 2 and 3. A large database

A made-up installation on the same host: 1.4 GB, 4,000 threads (1,365 active), 240,000 messages, 20,000 runs, 300,000 run
events. Load 27-37. A preload timed every SQLite statement on the server's thread. The probe is
[interactive-under-load](../verification/bench/interactive-under-load/README.md): 6 background readers and a writer.

| 45-60 s window                           | Share of time in SQLite | `ui.contributions` p50 / p95 | `inbox.list` p50 / p95 | Worst probe |
| ---------------------------------------- | ----------------------- | ---------------------------- | ---------------------- | ----------- |
| Idle                                     | under 1%                | 51 / 108 ms                  | 53 / 115 ms            | 0.4 s       |
| Loaded, no sweep running                 | 17%                     | 107 / 223 ms                 | 118 / 322 ms           | 1.6 s       |
| Loaded, while finished runs are archived | 59%                     | 316 / 1,555 ms               | 328 / 1,749 ms         | 3.7 s       |

- **The database is usually fast; the first read from disk is not.** The events of 50 runs took 1,020 ms the first time and
  9 ms the second, through the right index. An index cannot fix that; not waiting for it on the main thread can.
- **The sweeps are the worst offender.** Archiving finished runs spent 15.3 of 49 s in 20 reads of up to 962 ms. Archiving
  old messages added 21 of 64 s in another window, with many failing reads in it, so its call times are not quoted.
- The p95 of 13.4 s from 2026-12-19 did not come back. That run had another machine, real data and 12 CPU burners, so this
  is not proof of an improvement.
- **`threads.counts`**: p50 293 ms, p95 360 ms, 2.0 s the first time (4.1 s in an earlier cold run). When warm, one count
  holds the thread for about 175 ms: 75% reads runs (four queries), 16% the store's own counts with the double unread query, 9% the
  placement rows. With one message a second it recounts every second: about 18% of the thread, to send the same numbers.

Proposed order, no code written: move both archive sweeps to their own connection outside the main thread, or read in
smaller pieces with a pause; then keep the run part of the counts and update it for the thread that changed; measure again
before considering a general read pool.

Limits: the sweeps had a full backlog to work through, more than an installation that has swept every day; one run per row, a busy host, made-up data whose rows are more regular than real ones, and the inbox nearly empty.
