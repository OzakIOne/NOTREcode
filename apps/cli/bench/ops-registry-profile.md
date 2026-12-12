# ops-registry-profile: what the contract-only kernel build costs

`apps/cli/src/commands/ops.ts` builds `makeKernel([contractsPlugin])` for one reason: to read the contract table. That
kernel opens no SQLite, no provider and no tool, and `ops list` / `ops describe` are its only callers — so the comment
there calls `ops` "the startup benchmark" without a number behind it. This bench puts a number on it by profiling the
three registry commands apart on a production Node bundle, and answers whether the narrow kernel build is worth a future
change.

**Answer: no separate change.** The kernel build is 0.6 ms in process and everything named after the contract table is
6.2–7.5 ms of samples on a 215–443 ms startup. The same table's cost is the _import_ of the contract chunks (inside
`module-load`, 79.9–128.7 ms), which the lazy command table already owns. Numbers and reasoning below.

Runner: `apps/cli/bench/ops-registry-profile.ts`. Parser proof: `apps/cli/test/ops-registry-profile.test.ts`.

## Method

- **Machine, toolchain, load.** Apple M1 Pro, macOS 26.5.1, Node **v24.21.0** (`~/.nix-profile/bin/node`,
  V8 13.6) — this machine resolves `node` from Nix, not from the pinned `.node-version` 24.11.1. `/usr/bin/uptime`
  one-minute load was 6.02–7.71 while measuring; the machine runs other agents, so **compare sample counts, buckets and
  ratios, never wall time**.
- **Build.** `node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/k7ops/dist` at `1ce0d2b2`: `dist/mao.mjs` plus
  498 chunks under `dist/chunks/`. No web assets and no Bun binary: both are outside these workloads.
- **Workloads** — `ops list --json` (the contract table, 366 rows), `ops describe threads.list --json` (one contract read
  of the same table, 1 row), `operations list --json` (the live registry behind a trusted project, 524 rows).
- **Samples.** Five _traced_ runs per workload carry `--cpu-prof` (default 1 ms interval) and own every attributed
  microsecond; five _untraced_ runs go beside them so the profiler's own cost stays visible instead of being averaged into
  the answer. Each run is a fresh process on a scratch `NOTRECODE_HOME`/`NOTRECODE_PROJECT` with `NOTRECODE_SHARED_SERVER=off`.
  There is no warm-up pass: the median of five absorbs the first run's cold page cache, and the table prints no min/max.
- **Acceptance.** A run is measured only after its child exited 0 _and_ its stdout decoded against a Schema for that
  command's `--json` shape; a crash, a timeout or a shape change fails the bench instead of printing a row.
- **`attributed ms`** is Σ `timeDeltas` over the accepted samples, not wall time; the traced wall column is only there to
  show what the sampler itself costs (269 ms traced against 244 ms untraced for `ops list`, about 10 %).

## 2026-11-30 08:31 — production bundle, five traced and five untraced runs each

| workload                    | samples | attributed ms | registry | module-load | runtime | other | unassigned | rows | traced ms | untraced ms |
| --------------------------- | ------: | ------------: | -------: | ----------: | ------: | ----: | ---------: | ---: | --------: | ----------: |
| `ops list --json`           |     145 |         215.0 |      7.1 |        79.9 |    23.7 |  91.0 |       21.6 |  366 |       269 |         244 |
| `ops describe threads.list` |     154 |         229.8 |      6.2 |        75.2 |    30.6 |  91.9 |       24.0 |    1 |       282 |         252 |
| `operations list --json`    |     321 |         442.8 |      7.5 |       128.7 |    44.9 | 222.3 |       33.3 |  524 |       501 |         452 |

Buckets are one frame's evidence: `registry` = `apps/cli/src/registry.ts` or `packages/kernel/src/` in a source run, the
`contracts-*`/`kernel-*`/`registry-*` chunks in a bundle; `module-load` = V8 compiling a module or Node resolving, reading
or linking one; `runtime` = Node's own builtin frames; `other` = every other script (Effect, the command tree, the plugin
code a live registry starts); `unassigned` = `(idle)`, `(program)`, `(garbage collector)` and undeclared sample ids.

A second batch of five runs on the same build put `registry` at 6.1 / 6.0 / 6.0 ms, and a short two-run batch at 4.5 ms,
so the range across three batches is **4.5–7.5 ms** — 5 to 8 samples of a 1 ms sampler. The sampling quantum is most of
the spread, which is why the decision below reads the bucket as "under 10 ms", not as 7.1.

The hottest frames are the same three shapes in every workload: `compileSourceTextModule` in `node:internal/modules/esm/utils`
(18–21 samples, 27–32 ms, split across three node ids for the same function), `(garbage collector)` (8–10 samples) and the
entry `r` in `mao.mjs` (6–9 samples). `ops list` loads `chunks/start-*`, `chunks/NodeStdio-*` and
`chunks/builtin-operations.gen-*`; the live command adds `chunks/node-*` and Effect's own code, which is why its `other`
is 222 ms against 91 ms.

## The one-pass counter: 366 contract rows for 0.6 ms

`node apps/cli/bench/ops-registry-profile.ts --count 5` builds the same `contractsPlugin` kernel in this process, one pass
at a time, and counts what it registers — a benchmark-only pass, never a patch to the CLI:

    contracts kernel	366, 366, 366, 366, 366 operations	median build 0.6 ms

366 operations, identical in every pass, 0.6 ms to arrange — a two-pass run reports 3.1 ms for its colder sample, so read
this as **sub-5 ms**, not as 0.6 ms exactly. The count matches `ops list --json`'s 366 rows, and the live registry is 524.
Either way the build excludes importing the contract modules — that cost is the `module-load` bucket above, and it is two
orders of magnitude larger.

## Source run, for the import/CPU caveat

The same bench pointed at the unbundled entry (`node apps/cli/bench/ops-registry-profile.ts apps/cli/src/main.ts 3`) names
frames by file instead of by chunk, which is what makes the caveat visible:

| workload                    | samples | attributed ms | registry | module-load | runtime | other | unassigned | rows |
| --------------------------- | ------: | ------------: | -------: | ----------: | ------: | ----: | ---------: | ---: |
| `ops list --json`           |     430 |         599.5 |      2.4 |       259.6 |   214.7 |  98.7 |       24.3 |  366 |
| `ops describe threads.list` |     415 |         574.6 |      2.5 |       239.7 |   204.0 |  98.1 |       27.2 |    1 |
| `operations list --json`    |     852 |       1,166.6 |     14.8 |       451.0 |   404.6 | 272.5 |       59.6 |  524 |

`apps/cli/src/registry.ts`'s own module evaluation is **2.4 ms**: the contract table is data, and arranging it is cheap in
either form. Everything else the source run pays over the bundle (599.5 against 215.0 ms attributed) is Node compiling
`.ts` modules it would not compile from a bundle — not registry work.

## What these sample counts cannot tell

- **Import versus CPU.** `module-load` sums V8's compile frames, Node's resolution frames and the `read`/`open` builtins
  that load a chunk, and a sample cannot say which of the three it interrupted, nor how much of it was waiting on the page
  cache. The 79.9 ms of `ops list` is therefore "loading code", never "compiling code".
- **Which function.** A production bundle is minified: the only signal left is the chunk a frame lives in. A contracts
  table inlined into a shared chunk is counted in `other`, so `registry` is a **lower bound**, and no function inside a
  chunk can be named from the profile.
- **The sampling quantum.** One sample is 1 ms, so 6–8 samples cannot separate 6 ms from 7.5 ms, and a change worth less
  than ~2 ms would be invisible here at any run count that fits a bench.
- **Inclusive versus exclusive time.** These are self times: the cost of the module that _calls_ `compileSourceTextModule`
  is not in `module-load`, so per-bucket sums describe where the CPU was, not who caused it.

## Decision

The contract-only kernel build does not warrant a future change of its own:

1. Arranging the table is sub-5 ms in process (0.6 ms median over five passes), against a 215–443 ms startup on the
   production bundle.
2. Everything the profile can name as the contract table's is 4.5–7.5 ms of samples — under 4 % of `ops list`, under 2 %
   of `operations list` — and it is flat across all three commands, so it is not the part that grows with the live registry.
3. The dominant terms are loading code (`module-load`, 79.9–128.7 ms) and running dependencies (`other`, 91.0–222.3 ms).
   A change that built less kernel per command would move at most 3 %, and would not touch either term.

If the number is ever worth attacking, the target is the number of contract chunks `ops list` imports, which is the lazy
command-table work of `plans/lazy-boot` under the `plans/03-harness.md` budgets — the same change that would cut
`module-load`. Until then the `ops` comment's claim ("that is why `ops` is the startup benchmark") stands as written, and
TRACKER G6 needs no reopening for this.

## Reproduce

    node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/k7ops/dist
    node apps/cli/bench/ops-registry-profile.ts /tmp/k7ops/dist/mao.mjs 5   # production bundle, 5 traced + 5 untraced
    node apps/cli/bench/ops-registry-profile.ts apps/cli/src/main.ts 3      # source run, frame names by file
    node apps/cli/bench/ops-registry-profile.ts --count 5                   # contract rows and the in-process build

The bench keeps its scratch home, project and profiles in one `makeTempDirectoryScoped` directory and removes them on
exit; nothing it writes is committed workspace state.
