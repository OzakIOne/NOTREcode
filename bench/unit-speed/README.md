# Unit test speed

Owner-approved program (2026-12-07), four fixes in this order, each one measured before and after on the same revision
and host, with a shadow run (old and new on the same tree, no failure the old one caught may be missed) and numbers in
its commit body and here. A fix under 5 % wall time is reported and skipped. The fleet scripts live on the lander
(`m1-perso:~/fleet/bin`); `tooling/land-shard/shard-unit.sh` here is their source.

The measured runs use one checkout (`TREE`), one durations file (`$SHARD_DURATIONS`, Vitest's `results.json` of the last
full run), and a hosts file. Nothing here runs on the owner's Mac: the tree ships by `rsync` and the tests run on the
fleet hosts.

## The headroom before fix 1

`queue/imbalance.mjs <gates.jsonl> <results.json>` replays the static plan of every full unit run the lander recorded
and compares, per host, the work it was given with the work it delivered. `queue/imbalance-2026-12-07.json` (57 runs,
2026-12-07 01:40–13:08) reads:

| What                              |       p50 |       p90 |     worst |
| --------------------------------- | --------: | --------: | --------: |
| full unit run, wall               |     4m21s |     5m17s |     6m23s |
| **end spread between the shards** | **1m47s** | **2m59s** | **4m28s** |

The plan weights a host by `workers × speed`, with `speed` fixed at 4.8 (lander) / 1.2 (emi) / 1.0 (cachyos). The
lander's 4 workers really delivered 7.5 to 17.8 reference seconds per wall second against the 19.2 the plan promised, yet
the plan kept sending it about 80 % of the work. The shard ends, not the total work, set the wall time: half of all
file-seconds sat in files the static split had put on one host.

## Fix 1: one shared work queue across the shard hosts, longest file first

`tooling/land-shard/shard-unit.sh` (revision `@ in this repository, `bench/unit-speed` is its record`):

1. The plan packs the files, longest first, into chunks of about 20 reference seconds. A chunk is only the claim unit.
2. Each host ships the tree once, then claims its share of the next round under one `mkdir` lock: about 1/3 of the
   remaining wall time, weighted by each host's measured throughput. It runs the whole claimed batch in ONE
   `vitest run`, then replaces its configured speed with the reference seconds per wall second it just did and claims
   again.
3. A batch without Vitest's summary (OOM, an ssh drop) stops that host claiming; every chunk it held is retried at the
   end on a host that finished its own. An empty file list never reaches `vitest run` (a missing list would run the
   whole project), and `rc` stays 0 green / 1 red / 75 a chunk that never completed.

The first design ran one Vitest per chunk. It measured **11m19s against 9m06s** for the static split on emi + cachyos:
Vitest's startup was paid per chunk and every chunk ended waiting for its longest file. That is why the unit of work is
a batch, not a chunk.

### Measurement

Run: `.tmp/speed/run-ab.sh` (kept in `queue/run-ab.sh`), old `shard-unit.sh` from `main@origin` against the new one,
back to back, same tree, same hosts file, same durations. The pair runs only while `landq.sh status` has no landing
running; a pair a landing overlapped is discarded.

Real runs on the two hosts that were up (m1's 4 workers, cachyos; the lander's own shard is part of every production run):

| Runs                        | Hosts at the time  |       Wall | Ends            | Spread |
| --------------------------- | ------------------ | ---------: | --------------- | -----: |
| static, 13:41               | emi 8w, cachyos 3w |      9m06s | 9m06s / 7m40s   |  1m26s |
| ten-emis-cachyos, 13:58     | emi 8w, cachyos 6w |      4m44s | 4m42s / 3m42s   |  1m00s |
| chunk-per-invocation, 13:41 | emi 8w, cachyos 3w | **11m19s** | 11m19s / 10m42s |  0m37s |

The last row is the regression that made the design one batch per round: the ends were level, but paying Vitest's startup per
chunk and idling at every chunk's longest file cost 2m13s.

The full pair for the batch design is blocked on 2026-12-07 afternoon: emi dropped at 14:30, m1-perso flapped in and out of
Tailscale, cachyos sat at load 20-30, and the land runner started lines while the pair ran (110, 111), so the pairs were
discarded per the rule above. It is re-run on the first idle window and filled in here; `shard-unit.sh` is deployed to the
lander and the A/B compares it with `main@origin`'s version, so the pair does not need another build.

### Shadow

Both runs of the pair executed the same `unit` project on the same tree, so the shadow is the failing-file set of the
old run against the new one (`queue/compare.mjs`). Every batch that leaves no Vitest summary is an incomplete chunk (rc 75, retried), so a lost file cannot pass silently:
`queue-stub.sh` proves the retry path with a fake fleet (17/17), and the real single-host runs reported every file they
ran (32/32, `--record` 32/32 with the merged dependency record). The full pair's shadow comparison lands with the pair.

## Fixes 2-4

Committed one at a time after fix 1, in the owner's order: split every unit file over 40 s by behaviour; one runtime boot
per file with fresh state per test; a template scratch home copied per test. Numbers are added here with each one.
## What one in-process CLI call pays (2026-12-07)

`boot/measure.test.ts` (own config, one worker, never part of a gate) times one `runCliIn` per phase on cachyos and on
this Mac, medians of 7. `pnpm exec vitest run --config bench/unit-speed/boot/vitest.config.ts`:

| Phase (cachyos / this Mac)                                         | cachyos | this Mac |
| ------------------------------------------------------------------ | ------: | -------: |
| `--version`, no runtime boot                                       |   11 ms |     6 ms |
| one call on a fresh scratch home (boot, migrations, seed, command) |  383 ms |   203 ms |
| the same call on a home a previous call migrated                   |  231 ms |    90 ms |
| the same call with no built-in entries (no plugin load)            |   58 ms |    16 ms |
| the binary's own entry (`runMain`)                                 |  309 ms |   172 ms |
| copy of a migrated home (fix 4's per-test cost)                    |    3 ms |    10 ms |

Read as: plugin load is 173 ms on cachyos (231 - 58), migrations plus seed 152 ms (383 - 231), and the boot itself
0.33-0.37 s - below the 0.4 s line the lead set, so fixes 3 and 4 stop and the lead decides. The saving each would buy:
the template home removes the 152 ms a call (224 reference seconds over 1474 calls, 4.7% of the 4745, under the owner's
5% rule on its own); a per-file boot removes 0.33 s a call (409 reference seconds, 8.6%) but needs the per-file reset
and leak guard. The first call in a fresh worker pays 8.1 s of module-graph transform on cachyos (2.4 s here) whatever
the boot does; `isolate: false` already shares it across a worker's files.

Fixes 3 and 4 (one runtime boot per file with fresh state per test; a template scratch home copied per test) are designed
in `.tmp/boot-reuse.md` and stop at the 0.4 s gate.

## The two costs left after the gate (2026-12-07)

**The first call in a fresh worker** pays Vitest's transform of the plugin module graph. Measured on cachyos (load 10),
same tree, cold then warm in one session:

| Measure                                                         | cold (`node_modules/.vitest-cache` absent) |     warm |    saved |
| --------------------------------------------------------------- | -----------------------------------------: | -------: | -------: |
| first call in a fresh worker (bench `fresh-call`, first sample) |                                   5 969 ms | 2 517 ms | 3 452 ms |
| a six-file Vitest invocation                                    |                                   8 899 ms | 4 579 ms | 4 320 ms |

The transform cache is already on (`--fsModuleCache` defaults to true, 57 MB here). A persistent `--fsModuleCachePath`
per host looks like the cache that survives a fresh `node_modules`, but it only hits within one checkout path: measured
and rejected below. The 4-9 s it promised off a 150-300 s gate is therefore not available, and the remaining 2.5 s is
module evaluation, which no cache removes.

**A persistent transform-cache dir does not warm a fresh checkout (measured, rejected)**: on cachyos at load 13-17, six
unit files, a fresh copy of this tree plus `pnpm install` per run, first invocation was 16 214 ms with an empty dir,
9 612 ms on the same path with the warm dir, 30 376 ms on a second checkout path with that same warm dir (a test failed
on that run at load, and it wrote a second copy of the cache, 29 -> 58 MB, for no warm start), and 24 666 ms with an empty
dir in that second copy. The saving exists only within one checkout path: Vitest 5 keys every cache entry by the module's
absolute path and the config root, so a new path can never hit. No current flow starts cold at a stable path either: `pnpm install --frozen-lockfile` keeps
`node_modules/.vitest-cache` (29 MB before and after an install on a shard copy), the lander worktree path is fixed
(`~/fleet/wt/_lander`), and its `git clean -e node_modules` keeps node_modules. A one-host full-gate A/B also hit the
1500 s shard timeout at load ~20, so it had nothing to add. Do not retry it unless a flow starts deleting `node_modules`
at a path that stays fixed.

**A narrower boot set per test file**: on a migrated home on cachyos, `status --json` costs 151 ms with every built-in,
80 ms with the five-entry set `apps/cli/test/remote-plugins.test.ts` already pins, and 25 ms with none. A realistic
per-file set therefore saves about 71 ms a call (89 reference seconds over the 1 257 convertible calls, 1.9% of the
4 745); the empty-set ceiling is 126 ms a call (3.4%). Under the 5% rule either way: reported, not built.
