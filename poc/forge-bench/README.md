# forge-bench — startup measurement for `mao forge` candidates

Measurement tools, not product code. They answer: where does a cold `mao` spend time and memory, and what does each forge
technique change, on named hardware with paired, interleaved runs.

## Tools

1. `bench.mjs <spec.json> <out.json>` — Linux only. Runs every variant of a workload in turn (A B C A B C …) so drift and
   background load hit all variants alike; pins with `taskset`; reads wall time, peak RSS and CPU from GNU `time`; for
   `serve` workloads it times spawn → first `http://` line and reads `VmRSS` / `Pss` from `/proc` after a settle delay.
   Any non-zero exit aborts the run (a quick hand loop without that check once reported a "win" that was a failing
   command).
2. `profile-summary.mjs <file.cpuprofile> [topN]` — reads a V8 or Bun `.cpuprofile`: self time by chunk and function, and a
   timeline that classifies each sample as `loader` (resolve, read, compile), `eval` (under a module top-level body),
   `gc` or `runtime`.

Phase spans came from a throwaway patch (not committed) that provides an env-gated `Tracer` in `apps/cli/src/start.ts` and
spans around each plugin setup in `packages/kernel/src/kernel.ts`; `FORGE_SPANS=<depth>` prints them at exit.

## Setup used (2026-11-28)

Linux box: AMD Ryzen 7 3800X (8C/16T), 32 GB (15 GB visible to WSL2), kernel 6.18.58 WSL2, Node v24.22.3, Bun 1.4.2,
source `f94cdaac5fa6`. `node apps/cli/build.ts --no-binaries --no-web` (2.64 s), then `bun build --compile --minify
--bytecode --format=esm` of `dist/mao.mjs` (the shipped default artifact). Scratch `NOTRECODE_HOME` per variant (the
per-project command manifest is keyed on the bundle's own path, so variants sharing a home rebuild it on every switch),
one seeded thread, `NOTRECODE_SCRIPTED_MODEL` for the turn, `secret:BENCH_TOKEN` for `serve`. `taskset -c 4-7`, 15 runs
(turn 10, serve 6), 3 warm-ups (serve 1), 3 s settle. Load average 0.5–4 (other users' idle agents).

## Results (medians; p10–p90 in `results/*.log`)

Wall ms / peak RSS MiB. `serve` = spawn → URL printed; RSS after 3 s idle (PSS in brackets).

| Workload                 | Node bundle     | Node + compile cache | **Bun bytecode (shipped)** | Node snapshot, no warm | Node snapshot, traced warm |
| ------------------------ | --------------- | -------------------- | -------------------------- | ---------------------- | -------------------------- |
| `--version`              | 30 / 48         | 29 / 48              | 40 / 56                    | 130 / 101              | 201 / 126                  |
| `--help`                 | 231 / 109       | 188 / 95             | **116** / 115              | 267 / 139              | 297 / 154                  |
| `status --json`          | 551 / 148       | 468 / 140            | **243** / 144              | 474 / 161              | 392 / 161                  |
| `threads list --json`    | 399 / 121       | 336 / 110            | **194** / 133              | 363 / 139              | 322 / 149                  |
| `-p hi` (scripted turn)  | 907 / 183       | 819 / 177            | **487** / 183              | 787 / 184              | 717 / 179                  |
| `serve` ready / idle RSS | 594 / 155 (112) | 502 / 149 (106)      | **259** / 153 (151)        | 479 / 172 (134)        | 404 / 169 (131)            |

Bun, chunked bytecode vs one inlined module graph (`poc/forge-snapshot/build.ts --bun --no-snapshot`, then `bun build
--compile --bytecode --format=cjs`): `--version` 42 → 32, `--help` 118 → 112, `status` 247 → 252, `threads list` 199 →
196, turn 507 → 528, `serve` 261 → 273 ms with idle RSS 153 → 163 MiB. No gain.

## Where the time goes

Node bundle, `--cpu-prof` at 200 µs on an unminified build (profiled spans are ~20 % longer than unprofiled runs):

| Command           | loader (resolve/read/compile) | module top-level eval | GC  | runtime    |
| ----------------- | ----------------------------- | --------------------- | --- | ---------- |
| `status` (677 ms) | 272 (40 %)                    | 119 (18 %)            | 47  | 218 (32 %) |
| `-p hi` (1066 ms) | 322 (30 %)                    | 144 (14 %)            | 38  | 536 (50 %) |
| `--help` (244 ms) | 92 (38 %)                     | 42 (17 %)             | 11  | 88 (36 %)  |

Bun bytecode, spans (`status`, 233 ms to the last span): first runtime span at 92 ms (module evaluation, argument
parsing, project path); config load ~10 ms; 51 plugin setups run concurrently in a 40 ms window (sum 94 ms; heaviest
`secret-stores` 28.5, `secrets` 14.3, `compositions` 13.3, `threads` 6.6); the kernel's pure registry work after the
setups (operation map, contribution lists, validation, plugin hashes, identity for 368 operations) 21 ms; SQLite open and
migrations ~15 ms. Turn (`-p hi`, 471 ms): 70 setups in 65 ms (sum 183), pure registry 12.5 ms, `run start` 147 ms.

`secret store namespace` (24–28 ms) is a WebCrypto SHA-256 of a non-standard home path, so most of it is the first
WebCrypto initialisation and only scratch homes pay it; `~/.maocode` returns the constant name.

## Limits

WSL2 on one machine; no macOS rerun. Peak RSS from GNU `time` counts shared pages; Bun's PSS ≈ RSS because its binary is
one private mapping. `results/v2.log` holds the five-variant rows (its `serve` row aborted on a server orphaned by an
earlier cancelled run; `results/serve.json` is the clean rerun). The Node snapshot variants came from the `poc/forge-snapshot` PoC (removed; its builder stays in history), built for
this home's paths.
