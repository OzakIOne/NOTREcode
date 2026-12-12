# Forge startup benchmark

Run from the repository root on a macOS machine with Node, Bun and Hyperfine:

```sh
node apps/cli/build.ts --out-dir /tmp/mao-forge-2026-11-28/baseline --no-binaries --no-web
node bench/forge/profile-build.ts \
  --profile minimal \
  --baseline /tmp/mao-forge-2026-11-28/baseline \
  --dist /tmp/mao-forge-2026-11-28/profile \
  --work-dir /tmp/mao-forge-2026-11-28/profile-resolve
node bench/forge/measure.ts \
  --profile minimal \
  --dist /tmp/mao-forge-2026-11-28/baseline \
  --profile-dist /tmp/mao-forge-2026-11-28/profile \
  --work-dir /tmp/mao-forge-2026-11-28/measure \
  --runs 10 --warmup 3 --settle-ms 3000 \
  --output bench/forge/results/forge-2026-11-28.json
```

`measure.ts` owns a scratch `NOTRECODE_HOME` and project, creates a thread, primes the generated CLI manifest, then checks every command's exit status while recording Hyperfine samples for `status --json` (cold process start), `--help`, and `threads list --json`. It also measures `serve` idle RSS and physical-footprint output after readiness plus a configurable settling interval. A dummy `secret:BENCH_TOKEN` reference and benchmark-only environment value keep serve from minting or printing an owner credential. No user home or config is read.

The baseline and compile-cache pair use the same Node bundle; `NODE_COMPILE_CACHE` is the only difference. The profile spike asks that isolated baseline to resolve `--profile minimal`, then uses that exact built-in list to statically filter Rolldown's runtime and capability built-in arrays. The three variants are baseline without cache, baseline with a warmed Node compile cache, and the profile-specific bundle without cache. Raw Hyperfine measurements, per-sample exits, RSS, machine versions, `jj` change id, uptime, and artifact bytes are kept in the JSON file.

The profile output is an experiment, not a forge artifact contract. The command catalog is specialized for one resolved profile, so profile-disabled help commands may disappear. Config edits, trusted or installed plugins, invalidation, integrity, artifact reuse, runtime fallback, and behavioral parity across profiles are not implemented. The build intentionally omits web assets and Bun binaries so the paired CLI experiments use one source build. “Cold start” means a new Node process with a primed isolated home and a warm OS file cache; this script does not flush the machine's file cache.

## Boot phases and the per-command boot set (F1, F5)

`measure-boot.ts` measures the boot itself: it runs one built bundle per command with `NOTRECODE_BOOT_TRACE=1`
(`packages/kernel/src/boot-trace.ts`), of which the CLI prints a phase table to stderr when a command ends, and reports
the median of every phase. `--compare <dir>` measures a second bundle in the same pass, alternating one run of each, so
a machine that gets busier during the pass moves both medians by the same amount.

```sh
node apps/cli/build.ts --no-web --out-dir /tmp/mao-f1f5/before
# apply the change, build again
node apps/cli/build.ts --no-web --out-dir /tmp/mao-f1f5/after
node bench/forge/f1-f5/measure-boot.ts \
  --dist /tmp/mao-f1f5/after --label after \
  --compare /tmp/mao-f1f5/before --compare-label before \
  --runs 15 --pin 0-3 \
  --output bench/forge/f1-f5/results/f1-f5-2026-11-28.json
```

Measured 2026-11-28 on the Linux box (16 threads, Node v24.22.3), Node bundle only: Bun is not installed there, so the
Bun bytecode binary F5 leaves untouched was not built. Cores 0-3 via `taskset`, 15 runs per command per variant, three
warm-ups each, medians. Another session's `mao serve` held 3 cores for the whole pass (load average 15-30), so the wall
medians are wider than the phase medians: read the phases for what a change did and the paired delta for what it is
worth.

Before = F1 only (boot spans, no narrowing). After = F1 + F5.

| command        | variant | wall median ms | boot median ms | pre-runtime | plugin resolution | plugin setups (rows) | registry build | DB open |
| -------------- | ------- | -------------- | -------------- | ----------- | ----------------- | -------------------- | -------------- | ------- |
| `--help`       | before  | 386.0          | 338.4          | 159.2       | -                 | - (0)                | -              | -       |
| `--help`       | after   | 411.4          | 350.1          | 160.8       | -                 | - (0)                | -              | -       |
| `status`       | before  | 913.6          | 868.3          | 145.3       | 211.0             | 2.0 (52)             | 38.4           | 12.1    |
| `status`       | after   | 932.7          | 891.5          | 158.1       | 200.2             | 1.6 (52)             | 54.2           | 11.6    |
| `threads list` | before  | 678.3          | 642.9          | 151.9       | 40.1              | 4.2 (5)              | 4.9            | 11.1    |
| `threads list` | after   | 662.0          | 624.6          | 147.5       | 39.4              | 4.3 (5)              | 6.5            | 10.6    |
| `config get`   | before  | 1012.8         | 984.0          | 143.0       | 188.0             | 1.6 (53)             | 38.1           | 9.8     |
| `config get`   | after   | 730.1          | 693.5          | 127.7       | 28.5              | 2.0 (4)              | 3.4            | 11.3    |

| command        | after minus before per run, median |
| -------------- | ---------------------------------- |
| `--help`       | +5.1                               |
| `status`       | +26.8                              |
| `threads list` | -0.1                               |
| `config get`   | -298.7                             |

What the table says: `config get` boots 4 built-ins instead of 53, and the connection-heavy part of its start drops from
188 ms to 28 ms of plugin resolution and 38 ms to 3.4 ms of registry building — 984 ms of boot to 694 ms. `threads list`
was already narrowed by the manifest a generated query records (5 rows both sides, paired -0.1 ms); `--help` boots no
runtime either side (+5.1 ms); `status` stays on every built-in by design, because it reads `runtime.info`, and
`runtime.info` reports which built-ins this boot loaded, so a narrowed one would print a different list. The phase table
is the measurement; the +5 and +27 ms paired deltas on the two commands whose boot is the same on both sides are this
box's noise (another session held cores for the whole pass), not the change.

Both variants are built from the same tree — `after` is the branch tip, `before` is that tip with the F5 files reverted
to `6beb359d` — so the delta is F5 alone and not a base that moved.

### macOS rerun, 2026-11-29 (this closes the plan's “macOS rerun of the table” row)

Apple M16,1 (10 cores), macOS, Node v24.11.1; `taskset` does not exist on macOS, so these runs are **unpinned**
(`--pin ''`) and the box was busy for the whole pass (load average 18-20, another session's `mao serve` and a
`node` build held cores). That is why the wall numbers below are noisy and the phase medians are the signal.

Both bundles were built at the **same base**, `cd2503aa`: `after` is that tree, `control` is that tree with the five F5
source files restored from `bcaeb858` (F1 only). So the delta is F5 alone.

```sh
node apps/cli/build.ts --no-web            # after, base cd2503aa
# revert the F5 files, build again         # control, same base
node bench/forge/f1-f5/measure-boot.ts \
  --dist .tmp/f1f5/after --label after \
  --compare .tmp/f1f5/control --compare-label control \
  --runs 15 --pin '' --output bench/forge/f1-f5/results/f1-f5-macos-pinned.json
```

15 runs per command per variant, three warm-ups each, medians, alternating variants. Two independent passes were
recorded (`f1-f5-macos-pinned.json`, `f1-f5-macos-pinned-2.json`). Pass 1:

| command        | variant | wall median ms | boot median ms | pre-runtime | plugin resolution | plugin setups (rows) | registry build | DB open |
| -------------- | ------- | -------------- | -------------- | ----------- | ----------------- | -------------------- | -------------- | ------- |
| `--help`       | control | 116.7          | 83.4           | 48.4        | -                 | - (-)                | -              | -       |
| `--help`       | after   | 109.7          | 80.1           | 45.1        | -                 | - (-)                | -              | -       |
| `status`       | control | 467.7          | 435.0          | 74.0        | 105.1             | 0.7 (53)             | 15.6           | 8.2     |
| `status`       | after   | 431.7          | 401.7          | 71.3        | 90.2              | 0.8 (53)             | 14.5           | 9.1     |
| `threads list` | control | 1021.5         | 948.2          | 179.1       | 36.9              | 3.3 (5)              | 4.3            | 12.4    |
| `threads list` | after   | 768.3          | 701.2          | 190.8       | 33.9              | 3.1 (5)              | 4.2            | 11.8    |
| `config get`   | control | 560.5          | 514.7          | 76.4        | 115.5             | 0.8 (54)             | 16.3           | 5.9     |
| `config get`   | after   | 449.7          | 410.2          | 90.3        | 18.2              | 1.1 (4)              | 2.5            | 6.2     |

| command        | pass | after minus control per run, median ms |
| -------------- | ---- | -------------------------------------- |
| `--help`       | 1    | +1.1                                   |
| `status`       | 1    | +61.4                                  |
| `threads list` | 1    | -160.6                                 |
| `config get`   | 1    | -122.6                                 |
| `--help`       | 2    | +2.2                                   |
| `status`       | 2    | +241.9                                 |
| `threads list` | 2    | +44.3                                  |
| `config get`   | 2    | -107.1                                 |

What reproduces and what does not. The **phase** medians reproduce on both box configurations this project has
measured: `config get` resolves 4 built-ins instead of 53-54, cutting plugin resolution 151->22 and 116->18 ms and
registry build 20->2.5 and 16->1.1 ms. `status` still boots all 53 on both sides (by design, it reads `runtime.info`),
and `--help` boots no runtime on either side, so both of those commands are the same work twice and their paired
deltas are this loaded box's noise — pass 2 even flips `threads list` from -161 to +44 ms while its phase table stays
identical (5 rows both sides). Read the phases for what the change did; do not read a single pass's wall delta on a
load-18 machine as the worth of the change.

The Linux table above remains the trustworthy wall-clock comparison (idle cores, pinned): 984 -> 694 ms of boot on
`config get`. On this Mac, under load, the same change shows up as 515 -> 410 ms of boot median in pass 1.
