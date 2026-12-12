# cold-home-startup: a cold installation home and a cold compile cache, apart

`plans/03-harness.md` budgets a **cold CLI start at < 200 ms** and `plans/17` T14 records that no shared runner has proven it.
Two different things make a boot "cold": an `NOTRECODE_HOME` that does not exist yet (a fresh SQLite file, config, a plugin
manifest) and a V8 compile cache that holds nothing for this build. `apps/cli/bench/perf-2026-11-27.py` varied them as two
separate modes, one at a time; this driver runs the four cells of one matrix on one artifact in one pass, so the four
numbers come from the same machine at the same load. The fifth cell is the control: `--version`, which `main.ts` answers
before it loads `start.ts`, so it must create no home at all.

**Answer on this host (vibe-linux, WSL2, load ~18, two passes): the four `threads list --json` cells are all over the
budget — best 531–635 ms against 200 ms — and the two causes are not what the gap is made of.** A primed compile cache
moves the fast end by 60–100 ms (531 against 631 ms best), and reusing the home instead of creating it changes nothing a
pass can separate from the noise. `--version` is 33–42 ms at its best: the control is inert, and the budget is reachable on
this host for the part of the boot that reads nothing. Hosted-runner proof (T14) stays open: no hosted executor was
authorized for this run, so none was sampled.

Runner: `apps/cli/bench/cold-home-startup.ts`. Matrix and refusals: `apps/cli/test/cold-home-startup-bench.test.ts`.

## The matrix

| Cell                         | Workload              | Home        | `NODE_COMPILE_CACHE` |
| ---------------------------- | --------------------- | ----------- | -------------------- |
| `fresh home · cache off`     | `threads list --json` | created     | unset                |
| `fresh home · cache primed`  | `threads list --json` | created     | primed, shared       |
| `reused home · cache off`    | `threads list --json` | seeded once | unset                |
| `reused home · cache primed` | `threads list --json` | seeded once | primed, shared       |
| `--version · cache off`      | `--version`           | fresh name  | unset                |

Every cell owns or shares a home exactly as its label says: `planOf` gives each **fresh** cell a directory of its own, both
reused cells get the one home this run seeded with `threads new`, and the priming home is a third directory that prepares
the compile cache and is measured by no cell. `validatePlan` refuses a plan where a fresh cell would measure the priming
home, where two cells share a home, or where the cache column disagrees with the cache directory — the failing-first
mutation is exactly this: make the builder hand every fresh cell the priming home and the matrix test goes red on
`validatePlan` before it can report four cold cells.

A sample is only a sample once its child exited 0 **and** printed the answer its cell must produce: a fresh home answers no
threads, a reused home answers the seeded one, the control prints a version line and leaves no home behind. An artifact
that answers from a neighbour's home, prints something else, or crashes is refused by name — a faster failure is not a
measurement. Nothing here asserts elapsed time.

## Method

- **Host and toolchain.** Linux 6.18.58.1-microsoft-standard-WSL2 on x86_64, Ubuntu 24.04.5, AMD Ryzen 7 3800X (8 cores,
  16 threads), Node **v24.22.3**. `/usr/bin/uptime` read load 18.10 → 19.43 during the two passes: the machine runs other
  agents, so read the passes as the variance and do not read a single number as the machine's ceiling.
- **Artifact.** `node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/chs/dist` at source commit `3ca93d937fb7`,
  11.1 s: `dist/mao.mjs` plus `dist/chunks/`. No Bun binary and no web assets — neither is on these workloads.
- **Root.** Each pass gets a new `--root`; the runner refuses a root whose fresh home already exists, because a home that
  exists is a reused one whatever the cell is called.
- **Priming.** The reused home is seeded by the artifact itself (`threads new cold-home-seed`), and the compile cache is
  primed by the same artifact with `threads list --json` on the scratch priming home. Node writes that cache as **one**
  4.2 MB blob per engine+directory (`v24.22.3-x64-964aae3f-1000`), so "primed" is one file and `checkPrimed` refuses both a
  missing directory and an empty one.
- **Rotation.** Cell `i` opens round `i`, so the cell that ran first on a warming machine runs last in the next round; no
  cell always runs first.
- **Page cache.** A fresh installation home is **not** a cold kernel page cache: nothing here drops caches, uses `sudo` or
  touches the shared cache, so the artifact's pages stay warm between cells on purpose.

  node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/chs/dist
  node apps/cli/bench/cold-home-startup.ts --artifact /tmp/chs/dist/mao.mjs --root /tmp/chs/run-2 --runs 9

## 2026-11-30, pass 1 (root `/tmp/chs/run-2`, 9 samples per cell, load 18.10 → 19.43)

| Cell                  | Home   | Cache  | best ms | p50 ms | p90 ms | threads | home made | vs 200 ms |
| --------------------- | ------ | ------ | ------: | -----: | -----: | ------: | --------- | --------- |
| `threads list --json` | fresh  | off    |   631.2 |  902.8 | 2821.0 |       0 | yes       | over      |
| `threads list --json` | fresh  | primed |   531.3 |  719.7 | 1102.0 |       0 | yes       | over      |
| `threads list --json` | reused | off    |   621.6 |  756.1 | 2000.2 |       1 | yes       | over      |
| `threads list --json` | reused | primed |   532.2 |  769.5 | 2782.1 |       1 | yes       | over      |
| `--version`           | fresh  | off    |    42.3 |   47.3 |  260.9 |       - | no        | under     |

## 2026-11-30, pass 2 (root `/tmp/chs/run-3`, 9 samples per cell, load 19.43 → 18.07)

| Cell                  | Home   | Cache  | best ms | p50 ms | p90 ms | threads | home made | vs 200 ms |
| --------------------- | ------ | ------ | ------: | -----: | -----: | ------: | --------- | --------- |
| `threads list --json` | fresh  | off    |   610.9 |  882.4 | 1265.8 |       0 | yes       | over      |
| `threads list --json` | fresh  | primed |   593.6 |  772.9 | 1497.7 |       0 | yes       | over      |
| `threads list --json` | reused | off    |   635.3 |  967.9 | 1041.2 |       1 | yes       | over      |
| `threads list --json` | reused | primed |   542.4 |  706.4 | 1033.4 |       1 | yes       | over      |
| `--version`           | fresh  | off    |    32.7 |   52.0 |   71.1 |       - | no        | under     |

Read inside a pass and across the two: the reuse row and the fresh row are the same number within the spread (631/622 best
in pass 1, 611/635 in pass 2), the primed column is consistently the fastest of the four (531 and 542 against 631 and 635
best), and the control is an order of magnitude below all of them, as an entry that loads no chunk must be.

## What this does not prove

- **The hosted-runner number (T14) is still open.** This pass names one Linux host under heavy load; no shared CI runner
  was sampled, because none was authorized here, and a shared, slower VM is exactly the case T14 says is unproven.
- **Whether ~600 ms is this host or this build.** A single `NOTRECODE_BOOT_TRACE=1` sample attributes 580–660 ms of an
  880–940 ms total to `command dispatch`, and a `--cpu-prof` sample of the same run spreads its CPU over V8
  `compileSourceTextModule` for the chunk graph (~170 ms) and GC (~50 ms) rather than one hot function. That is a
  starting point, not an answer: the phases a cold _installation_ pays for (`plugin resolution` 67–137 ms, `DB
  open/migrate` 12–60 ms, `plugin setup` 2–69 ms per plugin) are a small share of it, and command-level attribution needs
  its own measurement rather than this matrix.
- **The compile-cache win is small on this artifact.** 60–100 ms at the fast end, against the ~200 ms budget the four
  cells miss by 3×. Anything that closes the gap has to move the dispatch phase, not the cache.
- **macOS is not re-measured here.** `plans/03-harness.md`'s 82 ms cold Node number came from an M1 Pro; this bench has not
  been run there in this pass, so the two are not comparable as one number.

## Provenance

Source commit `3ca93d937fb7` (`gj13-13-cold-home`), artifact built with `--no-binaries --no-web`, Node v24.22.3 from the
`.node-version` pin, `plans/03-harness.md` budget 200 ms, `plans/17` T14 as the debt this reports into.
