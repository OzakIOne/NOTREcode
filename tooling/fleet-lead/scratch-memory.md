# Scratch server memory, attributed to one `mao serve`

[measure-scratch-memory.ts](measure-scratch-memory.ts) answers one question with numbers: how much memory does **one**
scratch `mao serve` cost, and how much does one scripted turn add? It exists because the alternatives lie. A large
`MainThread` row in a process viewer belongs to some other process; the sum of every `mao` on the machine mixes this
install's service, a live terminal daemon and an agent's own CLI; and summing recorded RSS across a tree counts every
shared page once per process.

The harness spawns its own server on a scratch `NOTRECODE_HOME` and `--port 0`, records the pid **and the kernel's start
time** of what it spawned, and reads only `/proc` — `stat`, `status` and `smaps_rollup` — under the pids that identity and
its parent links select. It never reads `environ` or `cmdline`, never opens the directory of a process another user owns,
and never signals anything but the pid it started.

```sh
node tooling/fleet-lead/measure-scratch-memory.ts
```

One run boots the CLI from sources (`apps/cli/src/main.ts serve --port 0`) in a sealed environment (no provider key, no
`~/.maocode`, no signed-in profile), waits for the `ws://` line the server prints once its transport is bound, samples,
creates a thread and posts one message over the transport, runs `agent.run` on the scripted model (no tokens spent),
samples again, kills that process group and samples once more.

## Named-host report — cachyos-x8664-alex, 2026-11-30

Linux `6.18.65-1-cachyos-lts`, x86_64, Node 24.11.1, warm page cache, three consecutive runs of the recipe above, each
with its own scratch home. `RSS` is the resident set of the selected processes summed; `PSS` splits each shared page
among its mappers, so it is the closest reading of what the tree actually costs.

| phase          | processes | RSS                       | PSS                       |
| -------------- | --------- | ------------------------- | ------------------------- |
| ready          | 1         | 342.9 / 322.8 / 255.8 MiB | 276.6 / 253.8 / 190.4 MiB |
| after-turn     | 1         | 354.0 / 284.4 / 250.3 MiB | 288.6 / 215.1 / 187.3 MiB |
| after-teardown | 0         | 0.0 MiB                   | 0.0 MiB                   |

Each cell lists the three runs, first to last. Recorded output of the first run, verbatim:

```
| phase | processes | resident (RSS, double counts shared pages) | PSS (shared pages divided among mappers) | unreadable |
| ----- | --------- | ----------------------------------------- | ---------------------------------------- | ---------- |
| ready | 1 | 342.9 MiB | 276.6 MiB | none |
| after-turn | 1 | 354.0 MiB | 288.6 MiB | none |
| after-teardown | 0 | 0.0 MiB | 0.0 MiB | none |

ready: pids 3698261
after-turn: pids 3698261
after-teardown: pids none
- turn: 9607ef40-ac3d-468b-a786-47a5bdc32ce2 (thread c8042c89-54d7-45f8-97db-9d99e56321a5)
- teardown: every selected process is gone
- the live service on this host was never read or signalled: only the pid this run spawned
```

What the numbers say, and what they do not:

1. **One process, about 190–290 MiB of PSS at ready.** That is the whole boot: kernel, transport, the built-in plugins,
   SQLite. Nothing else on the machine is in it.
2. **A scripted turn is not a growth trend.** The first run grew by 11.1 MiB RSS / 12.0 MiB PSS; the second and third
   ended _below_ their ready reading, because the allocator returned what the boot left idle. Across three runs of the
   same recipe at ready, PSS ranges 190.4–276.6 MiB: a single reading is a snapshot of one boot, not a measurement of
   growth. Anything comparing two revisions needs several runs per side on the same host.
3. **No child at either sample.** This server spawns nothing for a scripted turn (its tools would, and a child that
   starts and exits between two samples is invisible). The lineage rule that makes children count is proven on synthetic
   rows instead — see the tests below — because a live sample cannot be timed to catch one.

## Unavailable fields

None in these three runs: every selected pid answered `stat`, `status` and `smaps_rollup`, which is what an
`unreadable: none` column means. When a field is withheld the report names the pid and the field
(`pid 4241 PSS unknown`) and leaves it out of the sum — an unknown is never added as zero, because zero would claim the
process shares nothing. On a host that mounts `/proc` with `hidepid` (or under a container whose task a different uid
holds), PSS is expected to come back unknown for every pid while RSS from `status` may still be readable.

## Limits

- **Snapshot, not a peak.** Both numbers are what the kernel holds at the instant of the read, so a page it may drop at
  pressure still counts, and a spike between two samples is missed.
- **Three phases only**: ready, after one scripted turn, after teardown. A long agent run, a tool-heavy turn or a
  second thread are not measured here; this is a diagnostic, not a benchmark, so nothing in it asserts a budget.
- **This host, this build, this kernel.** A different kernel's `smaps_rollup` rounding or a different Node build moves
  the ready reading by tens of MiB. That is why the host, kernel, toolchain and three runs are named above.
- **Only a process the harness spawned.** A `mao serve` someone else started — including the live service on this host —
  is not in the tree, not sampled, and never signalled.

## Tests

`pnpm exec vitest run tooling/fleet-lead/test/scratch-memory.test.ts` runs on synthetic `/proc` rows and spawns nothing:

| Behavior                           | What the test proves                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `parseStat`                        | A `comm` holding spaces and parentheses splits at the last `)`, and a truncated row is refused instead of given an invented identity. |
| `parseStatus` / `parseSmapsRollup` | Name, parent and `VmRSS`; and a withheld `Pss` stays `null`, never `0`.                                                               |
| `selectOwned`                      | Daemon, child and grandchild count; an identical display name outside the tree and the child of a **reused** pid do not.              |
| `totalsOf`                         | Resident and PSS are summed apart, unreadable pids are named, and `complete` is false when any field was withheld.                    |
| `renderReport`                     | Every phase, both memory labels and each unknown pid reach the report.                                                                |

Red-first evidence: with the module absent the suite failed to load (`Cannot find module '../measure-scratch-memory.ts'`).
The regression the order asked for is a **name-only** selection: replacing the identity test with
`rows.find(row => row.name === 'mao serve')` turns three selection tests red — `expected [ 4240, 4241, 4300 ] to strictly
equal [ 4231, 4240, 4241 ]`, the outsider `4300` counted as this service, and a vanished daemon still selecting a tree.
Restoring the pid-and-start-time identity makes all ten tests pass.
