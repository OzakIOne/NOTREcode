# cpu-attribution

Which packages and source lines a `mao` command's CPU time goes to — by **self** time, not the inclusive stack a
profile also carries.

`bench/tti/README.md` could only quote frames that appeared in a sampled stack, which says a function was on the stack,
not that it cost the time. `node --cpu-prof` writes the numbers that answer it; this tool decodes one `.cpuprofile` once
with a Schema and turns it into three tables: sampled total, self time per owner, and the top source frames.

## What it measures

- **Exclusive CPU time.** Sample `i` is charged `timeDeltas[i + 1]` microseconds (the last sample nothing), the DevTools
  convention. A child's time is never added to its parent.
- **Idle excluded from every share.** A profile records how long the process ran, idle included. `(idle)` is reported on
  its own and `share` divides by busy time, so a command that waited on I/O is not scored as if it were fast.
- **Source mode only.** The run is `apps/cli/src/main.ts` under Node, one process, no build step: TypeScript stripping,
  module loading and startup all appear in the profile. A bundle or a sourcemap is not attributed here, so a line in the
  report is a source line of this checkout, not of `mao.mjs`. Attribute a bundle by passing `--profile <file>` for a
  profile you produced yourself.

Owner buckets: a workspace directory (`packages/<name>`, `plugins/<name>`, `apps/<name>`, `tooling/<name>`), a
dependency by its last `node_modules/` segment (`@effect/sql`), `node` for one of Node's own internals, one of V8's
pseudo frames by name (`(idle)`, `(program)`, `(garbage collector)`, `(root)`), and `other` for anything else — native
frames (`(native):0 read`), `wasm://` frames, and code outside the root.

## How to run

```sh
# profile one command from source, on a scratch NOTRECODE_HOME (never ~/.maocode, never a running server)
node tooling/cpu-attribution/main.ts -- threads list
node tooling/cpu-attribution/main.ts --top 5 --json -- --help

# attribute a profile you already have, from any `node --cpu-prof` run
node --cpu-prof --cpu-prof-dir /tmp/prof apps/cli/src/main.ts threads list
node tooling/cpu-attribution/main.ts --profile /tmp/prof/*.cpuprofile
```

`--top N` (default 15) is how many frames are listed. `--json` prints the attribution itself: `totalMillis`,
`idleMillis`, `owners[{ owner, selfMillis, share }]` and `frames[{ frame, owner, selfMillis }]`. With neither
`--profile` nor a command after `--`, it exits 2 and names the one command to copy.

## Measured attribution (2026-12-01)

Host: AMD Ryzen 7 3800X, 16 threads, Linux 6.18.58.1 (WSL2) x86_64, Node v24.22.3, commit `69138a586`, load average
15.74 / 10.83 / 8.12 at the first run and 14.40 / 10.77 / 8.14 at the second — a busy machine, so the sampled totals are
larger than an idle one's and the shares are the stable column.

`node tooling/cpu-attribution/main.ts -- --help` — 1601.5 ms sampled, 42.9 ms idle:

| #   | OWNER                 | SELF ms | SHARE |
| --- | --------------------- | ------: | ----: |
| 1   | `node`                |   712.0 | 0.457 |
| 2   | `other`               |   564.2 | 0.362 |
| 3   | `effect`              |   119.2 | 0.076 |
| 4   | `(garbage collector)` |    98.4 | 0.063 |
| 5   | `apps/cli`            |    43.7 | 0.028 |

`node tooling/cpu-attribution/main.ts -- threads list` — 4229.9 ms sampled, 197.0 ms idle:

| #   | OWNER                 | SELF ms | SHARE |
| --- | --------------------- | ------: | ----: |
| 1   | `node`                |  1472.8 | 0.365 |
| 2   | `other`               |  1189.5 | 0.295 |
| 3   | `effect`              |   820.4 | 0.203 |
| 4   | `(idle)`              |   197.0 | 0.049 |
| 5   | `(garbage collector)` |   120.0 | 0.030 |

What the two rows say: `--help` and `threads list` are dominated by `node` (module loading, `compileSourceTextModule`
and `package_json_reader` lead its frames) and `other` (native `read` and `wasm://` frames), not by application code —
`apps/cli` is 43.7 ms of `--help`'s 1601.5. Source mode pays Node's per-run TypeScript stripping and module compilation
on every invocation, which is the cost [bench/tti](../../bench/tti/README.md#cli-and-tui-startup-measured-end-to-end-2026-11-30-before-the-o3-orders) measured from the outside; the profile names
the frames. `threads list` adds `effect` (820.4 ms) and `@effect/sql-sqlite-node` once a kernel opens SQLite. Idle is a
tenth of `threads list` and 2.7 % of `--help`, so neither number is a wait disguised as work.

This is measurement, not a speed claim: no optimization is made or proposed here, and a before/after needs two runs on
one idle machine.

## Tests

`tooling/cpu-attribution/test` runs the attribution over one hand-written seven-sample profile, so every number is
checkable arithmetic rather than a wall clock, and runs the command as a child process to read its JSON, its table and
its exit-2 hint.
