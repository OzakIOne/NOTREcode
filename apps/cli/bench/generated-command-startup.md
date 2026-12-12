# generated-command-startup: what the table costs a delivered `mao`

The numbers behind plans/17 row T7 ("generated commands add no measurable startup cost to `--help`, `ops`, completion").
`bench/generated-table.ts` times the same work **in process, from sources**, where a ~0.5 s type-strip boot swallows both
sides; the run recorded in `apps/cli/README.md` (2026-11-29) moved to the Node bundle but still compared wall time on a
machine at load 31→59. This driver times **two prebuilt artifacts** of the same commit, alternating them inside every
cell, on both runtimes the repository ships.

## Method

    node apps/cli/build.ts --no-web --out-dir /tmp/gcs/normal        # artifact A, this tree

Artifact B is the **same commit in a scratch worktree with one benchmark-only line** in `src/exposed/load.ts`: the first
statement of `generatedFor.args` returns `generatedCommands.none`, so the table is never planned — the patch says
`BENCHMARK-ONLY PATCH` in its own comment, is never committed, and B is built into another `--out-dir`:

    git worktree add --detach /tmp/gcs/tree-b HEAD
    # in tree-b: the one-line patch above, then
    pnpm install --frozen-lockfile && node apps/cli/build.ts --no-web --out-dir /tmp/gcs/none

Both builds produce `mao.mjs` (the Node bundle, `--no-web` so no UI is embedded), `chunks/` (498 files, 11 048 KiB on both
sides, same 499-module graph) and `mao-bun-bytecode` (109 MiB, the default install artifact). The bytecode binaries are
different files (`d842fa4b…` against `6e13dec5…`), so B is really the patched build.

A warm home, one `mao health list --json` on it with artifact A, then:

    NOTRECODE_HOME=/tmp/gcs/home NOTRECODE_PROJECT=/tmp/gcs/project NOTRECODE_SHARED_SERVER=off \
      node apps/cli/bench/generated-command-startup.ts \
        --node-a /tmp/gcs/normal/mao.mjs --node-b /tmp/gcs/none/mao.mjs \
        --bun-a /tmp/gcs/normal/mao-bun-bytecode --bun-b /tmp/gcs/none/mao-bun-bytecode \
        --runs 15

Twelve cells: two runtimes × three workloads × two pair orders (`a-first`, `b-first`), fifteen pairs each, so every
column is 30 invocations and the order is a control rather than a hidden variable. A Node artifact is started by `node`,
a Bun artifact is spawned directly. A sample that exits nonzero, or prints nothing, **fails the run**: a faster failure is
not a measurement. Nothing here asserts elapsed time; the matrix and refusal behaviour are the test's job
(`apps/cli/test/generated-command-startup-bench.test.ts`, red when a cell or an order is dropped).

## Provenance

Apple M1 Pro (arm64), macOS 26.5.1, Node v24.21.0, Bun 1.4.2, commit `1ce0d2b2`, `--no-web` builds of both artifacts, a
warm scratch home (`NOTRECODE_HOME`) and an empty project, `NOTRECODE_SHARED_SERVER=off`. The machine runs other agents:
`/usr/bin/uptime` read load 4.93 → 8.29 during the untraced pass and 7.42 → 7.78 during the traced one, so compare rows
inside a table, and read the two passes as the variance.

## 2026-11-30, untraced pass (15 pairs per side per cell, 30 samples per column)

| Runtime | Workload          | Side | p50 ms | p90 ms | stdout bytes |
| ------- | ----------------- | ---- | -----: | -----: | -----------: |
| node    | `--help`          | A    |  221.9 |  243.0 |         2548 |
| node    | `--help`          | B    |  158.3 |  175.4 |         1917 |
| node    | `ops --help`      | A    |  167.8 |  173.6 |         1604 |
| node    | `ops --help`      | B    |  167.5 |  179.6 |         1604 |
| node    | `completions zsh` | A    |  308.0 |  328.6 |          436 |
| node    | `completions zsh` | B    |  225.6 |  240.3 |          436 |
| bun     | `--help`          | A    |  100.1 |  109.2 |         2548 |
| bun     | `--help`          | B    |   47.8 |   54.9 |         1917 |
| bun     | `ops --help`      | A    |   48.8 |   49.9 |         1604 |
| bun     | `ops --help`      | B    |   49.2 |   50.5 |         1604 |
| bun     | `completions zsh` | A    |  121.5 |  127.5 |          436 |
| bun     | `completions zsh` | B    |   62.1 |   67.2 |          436 |

## 2026-11-30, traced pass (`--boot-trace`, 5 pairs per side per cell, 10 samples per column)

Every sample carried the boot table on stderr (`NOTRECODE_BOOT_TRACE=1` reaches both sides), and the table's own cost is
inside these numbers for A and B alike.

| Runtime | Workload          | Side | p50 ms | p90 ms | stdout bytes | boot trace |
| ------- | ----------------- | ---- | -----: | -----: | -----------: | ---------- |
| node    | `--help`          | A    |  230.3 |  244.7 |         2548 | yes        |
| node    | `--help`          | B    |  163.9 |  171.4 |         1917 | yes        |
| node    | `ops --help`      | A    |  165.2 |  175.8 |         1604 | yes        |
| node    | `ops --help`      | B    |  165.0 |  172.5 |         1604 | yes        |
| node    | `completions zsh` | A    |  298.1 |  304.9 |          436 | yes        |
| node    | `completions zsh` | B    |  216.8 |  223.2 |          436 | yes        |
| bun     | `--help`          | A    |  100.2 |  104.5 |         2548 | yes        |
| bun     | `--help`          | B    |   47.6 |   52.1 |         1917 | yes        |
| bun     | `ops --help`      | A    |   48.9 |   52.7 |         1604 | yes        |
| bun     | `ops --help`      | B    |   50.0 |   51.4 |         1604 | yes        |
| bun     | `completions zsh` | A    |  121.2 |  125.7 |          436 | yes        |
| bun     | `completions zsh` | B    |   61.7 |   64.1 |          436 | yes        |

## Reading it

- **`--help` is not free on a delivered artifact.** A prints 631 more bytes (45 more group words) and costs +63.6 ms p50
  on the Node bundle and +52.3 ms on the Bun binary, reproducibly in both passes (p90 gaps 67.6 ms and 54.3 ms). T7's
  "no measurable startup cost" does not survive being measured on the artifact: the in-process bench (`generated-table.ts`,
  12.71 ms to build the tree against 2.28 ms hand-written) accounted for only the smaller half, and the rest is the
  planning, the chunk loads it pulls in and printing the words.
- **`ops --help` is the control, and it is a clean one.** Same bytes (1604) and same time on both sides within 0.5 ms:
  a hand-written command's help never asks for the table, so its row measures the harness, the home and the machine, not
  the feature. Generated rows group under their own words (`fleet`, `budgets`, `watchtower`, …), never below `ops`.
- **The static completion request pays the table anyway.** `completions zsh` prints the same 436 bytes either way, yet A
  costs +82.4 ms (node) and +59.4 ms (bun). The boot trace puts it in `command dispatch` (160.6 ms against 80.7 ms on the
  Node bundle): `completions zsh` is not a leaf the hand-written table declares (`command-table.ts` has the root
  `completions` and takes the shell as an argument), so `needsCurrent` answers "may be a generated command" and the fresh
  manifest path runs before dispatch. That is a lazy-CLI defect, not a measurement error — it belongs to B17/B19, whose
  Own list this order does not touch.
- **Different output size is recorded, not normalized.** A's help is a larger answer by design; the byte column keeps the
  two apart instead of calling them equal work. Every other workload prints byte-identical output, which is what makes the
  `--help` row an apples-to-apples timing of the _same command with its own answer_.

## What this does not claim

No budget moves: plans/03's startup budgets, U14's broad ledger and Z18's chunk graph are owned elsewhere, and B17/B19
own the lazy-CLI behavior the `completions` row exposes. These are wall times on a loaded 10-core M1 Pro; instructions and
CPU per run, on an idle machine, are the numbers a budget decision should use.

To refresh: rebuild both artifacts from the recipe above, warm the home once, run the driver with `--runs 15` (and once
more with `--runs 5 --boot-trace`), and paste both tables with the load average read before and after each pass.
