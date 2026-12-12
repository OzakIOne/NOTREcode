# Forge manifest: graph, boot and RSS against the release build

Chunk 4 of [plans/work/composition.md](../../../plans/work/composition.md): does writing `dist/forge.json` change what
the CLI ships or how it boots? Measured 2026-12-06 on **cachyos** (AMD Ryzen 5 2600, 12 threads, Node v24.21.0, rolldown
1.3.4). The plan names emi for this; emi runs one suite at a time and was not used, so the numbers are from cachyos. The
host was shared: load average 10–18 during the runs, so the timings carry wide error bars and only differences well
outside them mean anything.

## Method

Two trees at the same revision, `main@origin` `e0fab7c38b08`: **base** is that revision as is (no forge), **head** adds
the forge (change `suttqqzm`). Each was installed with `pnpm install --frozen-lockfile` and built with identical settings:

    node apps/cli/build.ts --no-binaries --no-web --out-dir ~/fleet/tmp-ci/b11-forge/<side>
    node apps/cli/bench/forge-graph.ts --base ~/fleet/tmp-ci/b11-forge/base --head ~/fleet/tmp-ci/b11-forge/head
    hyperfine -N --warmup 3 --runs 15 'node <side>/mao.mjs --version' 'node <side>/mao.mjs --help' \
      'env NOTRECODE_HOME=<scratch home> node <side>/mao.mjs threads list --json'
    time -f %M node <side>/mao.mjs <args>      # GNU time from nixpkgs#time, 5 runs each

The scratch homes were new directories under `~/fleet/tmp-ci`, never `~/.maocode`. `forge.json` itself (480 KiB) is not
committed: rerun the build to get it.

## Graph

|                 |         base |         head |
| --------------- | -----------: | -----------: |
| entry `mao.mjs` |       1639 B |       1639 B |
| emitted files   |          607 |          607 |
| emitted bytes   | 12 321.6 KiB | 12 321.6 KiB |

605 of 607 files have identical content once chunk-name hashes are blanked. The other two (`chunks/build-*.mjs`,
`chunks/slot-*.mjs`) differ between any two builds of the same source: two local builds of head alone differ in 4. The
forge adds no module, no chunk and no byte to the bundle.

What the forge records about the head build:

1. Entry: 1 639 B, 6 modules; its static closure is the entry alone (1 chunk), so a bare `mao` parses nothing else.
2. Lazy graph: 606 chunks, 2 477 modules, 12 320.0 KiB.
3. 119 commands in the generated loader table, 0 with an unknown closure.

| per-command closure |       min |      median |         p90 |         max |
| ------------------- | --------: | ----------: | ----------: | ----------: |
| bytes               | 986.7 KiB | 1 017.2 KiB | 1 081.8 KiB | 2 022.0 KiB |
| chunks              |        13 |          19 |          31 |         128 |
| plugin packages     |         1 |           2 |           5 |          74 |

The largest closure is `mao get-help` (74 plugin packages). A closure is what the command's module imports statically, not
what its run then loads through the runtime's own loader table: it is the floor of what a command evaluates, and the set
an F5 loader can select without guessing.

## Boot and RSS

| Command               |     base [ms] |     head [ms] |
| :-------------------- | ------------: | ------------: |
| `--version`           |    63.6 ± 5.9 |    60.3 ± 7.1 |
| `--help`              |  422.4 ± 43.0 |  322.6 ± 56.5 |
| `threads list --json` | 793.7 ± 132.2 | 816.8 ± 100.9 |

Peak RSS, median of 5: `--version` 75 160 vs 73 260 KiB, `--help` 116 328 vs 116 540 KiB, `threads list --json`
167 332 vs 167 200 KiB. The bundles are the same code, so these differences are the host's load, not the forge: the
`--help` gap swapped sign between two runs (393 vs 431 ms in the first).

## Build

The forge runs after rolldown: it hashes 607 chunks and walks one closure per command. A first version cost 0.6–0.8 s on
this host (base 3.0 s, head 4.4 s, hyperfine 6 runs): a plugin lookup per module per closure and a linear module search.
Precomputing each chunk's packages and a module-to-chunk map, and filtering the resolve hook to the loader table's own
imports, brought it to the noise: base 2.86 ± 0.43 s, head 2.55 ± 0.26 s (8 runs, load 11). Locally (Apple M4) a build is
about 1.1 s either way. Peak RSS of one build: 756 MB base, 869 MB head in the last run and 814 vs 806 MB in the first,
so the forge's extra hold on the chunk code is inside the run-to-run spread.

## Not measured

1. The compiled Bun binary: the forge reads rolldown's output, and Bun compiles that same `mao.mjs`, so its size cannot
   move with the forge; it was not rebuilt here.
2. A prototype that loads per-command closures (F5): nothing reads `forge.json` at run time yet, so no saving is claimed.
