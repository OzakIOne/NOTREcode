# Release binary size: where the bytes go

Chunk C0b of [plans/work/cli-core-split.md](../../../plans/work/cli-core-split.md): before building packs (C3, C5, C6),
how much of a release binary is the Bun runtime, how much is the JS, its bytecode and the embedded UI, and how much a
core-only binary (S1 bootstrap + S15 offline set) saves against today's full set.

Measured 2026-12-07 on **emi** (AMD Ryzen 7 3800X, WSL2, Node 24.22.3, **Bun 1.4.5**, rolldown as pinned), tree
`main@origin` `8a805b9364af`:

    node apps/cli/bench/binary-size.ts --root ~/fleet/tmp-ci/r60-c0b                              # linux-x64 (host)
    node apps/cli/bench/binary-size.ts --root ~/fleet/tmp-ci/r60-c0b-darwin --target bun-darwin-arm64

Sizes are bytes on disk of the compiled file; one build per cell (sizes are deterministic, no noise band).

## Method

1. **empty**: `bun build --compile` of `console.log("empty")`.
2. **full**: `apps/cli/src/main.ts` bundled exactly as `apps/cli/build.ts` does (same externals, minify, code splitting,
   the forge resolution plugin), then `bun build --compile --minify` like the release (`--bytecode --format=esm` in the
   bytecode cells).
3. **core**: the same bundle with every `plugins/*` package outside S1 + S15 left external, in rolldown and in Bun. The
   set (the `bootstrap` and `offline` lists in the script): config, plugin-manager, storage-sqlite, mcp; threads, runs,
   events-bus, models, agent-loop, tools-core, instructions, memory, observability, inbox, processes, terminal, web-app,
   web-auth, ui-kit. `packages/*` libraries are always in. An import of an external package fails when it is reached, so
   this is the floor of a core binary, not a working one; both core binaries still answer `--version` and `--help` on a
   scratch home (linux-x64 smoke, exit 0).
4. **ui**: `apps/web/dist` embedded (5.0 MiB of gzip, base64 in the bundle) plus every plugin's `ui/` folder (0.5 MiB,
   0.1 MiB for the core set). **no ui** leaves both out.

## Numbers

| binary                                     | darwin-arm64 B |   MiB | linux-x64 B |   MiB | JS bundle MiB |
| ------------------------------------------ | -------------: | ----: | ----------: | ----: | ------------: |
| empty                                      |     89 160 066 |  85.0 | 109 209 776 | 104.2 |             0 |
| empty · bytecode                           |     89 160 066 |  85.0 | 109 209 776 | 104.2 |             0 |
| full · ui                                  |    110 460 546 | 105.3 | 130 353 328 | 124.3 |          20.4 |
| **full · ui · bytecode (today's release)** |    167 129 730 | 159.4 | 186 579 120 | 177.9 |          20.4 |
| full · no ui                               |    102 881 538 |  98.1 | 122 824 880 | 117.1 |          13.2 |
| full · no ui · bytecode                    |    151 476 354 | 144.5 | 171 047 088 | 163.1 |          13.2 |
| core · ui                                  |    105 589 506 | 100.7 | 125 524 144 | 119.7 |          15.7 |
| core · ui · bytecode                       |    143 913 858 | 137.2 | 163 543 216 | 156.0 |          15.7 |
| core · no ui                               |     98 423 298 |  93.9 | 118 401 200 | 112.9 |           8.9 |
| core · no ui · bytecode                    |    129 416 322 | 123.4 | 149 153 968 | 142.2 |           8.9 |

## What it says (darwin-arm64)

1. **The Bun runtime is 85.0 MiB of 159.4** (53 %). Bun 1.4.5's darwin-arm64 runtime is 26.9 MiB larger than the
   62 226 930 B Bun 1.4.2 measured on the Mac on 2026-12-06 (S16); linux-x64 is 104.2 MiB.
2. **`--bytecode` is the largest application cost: +54.1 MiB** on the full set (105.3 → 159.4), 2.6× the 20.4 MiB of JS
   it compiles. Without bytecode the whole application (JS + UI) is 20.3 MiB above the runtime.
3. **The embedded UI is +7.2 MiB plain and +14.9 MiB with bytecode**: the base64 asset map is a JS string, and its
   bytecode carries it again.
4. **A standard pack takes 22.2 MiB out of the release** (159.4 → 137.2), 14 % of the binary or 30 % of what sits above
   the runtime; without bytecode it is 4.6 MiB (4 %). Non-core plugins are 4.3 MiB of the 13.2 MiB of JS (no ui).
5. S16's threshold: under a quarter of the binary, so S11 (pack beside the binary) goes back to the owner with these
   numbers before C3, C5 and C6 build the pack machinery. Dropping `--bytecode` alone (−54.1 MiB) saves more than the
   split, but it makes `--version` ten times slower (startup section below), so it is not an option.
6. The core bundle still names 77 outside plugin packages from chunk-level static imports and 26 more only dynamically
   (darwin run, `core → outside`). Chunk-level means "some kept chunk imports it", not "a boot loads it": most are the
   generated command, contract and entry tables and the runtime's built-in loaders, which is C1's guard work.

## Startup: what `--bytecode` buys

The full · ui binaries of the linux-x64 run above, on emi (load 5.5–13.6 during the run), `hyperfine 1.19.0 -N`, scratch
working directory and scratch homes. **warm**: one primed home, 3 warm-ups, 20 runs. **cold**: a new home per run
(`--prepare 'rm -rf <home>'`), 15 runs; the page cache is not dropped (no root on emi), so cold means a cold
installation, not a cold disk. `serve-ready` is [serve-ready.sh](serve-ready.sh): `mao serve --port 0 --json` until it
prints its endpoints, then its process group is stopped.

| command       | warm plain [ms] | warm bytecode [ms] | cold plain [ms] | cold bytecode [ms] |
| ------------- | --------------: | -----------------: | --------------: | -----------------: |
| `--version`   |    471.5 ± 24.6 |         46.5 ± 7.3 |     328.7 ± 7.1 |         32.7 ± 1.0 |
| `--help`      |    609.9 ± 25.7 |        119.7 ± 7.8 |    483.1 ± 70.9 |       118.6 ± 14.9 |
| serve → ready |  1 546.8 ± 27.2 |      663.4 ± 108.9 | 1 831.2 ± 253.0 |    1 215.6 ± 180.7 |

Without bytecode a compiled binary parses the whole bundle before `main` runs: `--version` goes from 33–47 ms to
329–472 ms, ten times the 50 ms warm budget of plans/03. Dropping `--bytecode` would take 54 MiB off the release and
break the startup gate, so it stays; the size lever left is the split (S11) and trimming what the core imports.

    hyperfine -N --warmup 3 --runs 20 'env NOTRECODE_HOME=<home> <bin> --version' … '<serve-ready.sh> <bin> <home>'
    hyperfine -N --runs 15 --prepare 'rm -rf <home>' 'env NOTRECODE_HOME=<home> <bin> --version' …
