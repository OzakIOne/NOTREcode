# bundle-ascii: what a UTF-16 chunk source costs an idle REPL

V8 keeps every loaded module's source text on the heap for as long as the module lives. A source string with a single
non-ASCII character is a UTF-16 string, so one `›` in the REPL's prompt made the whole chunk cost two bytes per character
for the life of the process. `apps/cli/build-options.ts` now builds with rolldown's `output.minify.codegen.asciiOnly`,
which escapes those characters as `\uXXXX`.

**Answer: the chunks the idle REPL loads hold 1 875 544 B of text that stops being UTF-16, and the heap goes from 29.0 to
27.3 MB after a forced collection.** Every emitted file is ASCII, the bundle grows 16 159 B (+0.16 %), and no prompt or
answer changes. Numbers and method below.

Proof: `apps/cli/test/bundle-ascii.test.ts` bundles `src/repl-loop.ts` with the shipping options and asserts every emitted
chunk's code is ASCII (`apps/cli/test/entry-chunk.test.ts` still holds the bundle's chunking).

## Method

- **Machine, toolchain, load.** Linux 6.18.65 (`cachyos-x8664-alex`), AMD Ryzen 5 2600 (6 cores), Node **v24.21.0**; the
  checkout pins `.node-version` 24.11.1. One-minute load was 8.3–15.6 while measuring (other agents share the box), so
  **the heap numbers are the evidence and the milliseconds are not**: both bundles were sampled alternately, three runs
  each, twice.
- **Bundles.** `node apps/cli/build.ts --no-binaries --no-web --out-dir /tmp/o6-{before,after}` from the same commit, with
  only `apps/cli/build-options.ts` differing: `{ compress: true, mangle: true }` against the same plus
  `codegen: { asciiOnly: true }`. The shipped build path, not a second copy of its rolldown options.
- **Workload.** `node --expose-gc --max-semi-space-size=2 <dist>/mao.mjs repl` on a scratch `NOTRECODE_HOME`, under a PTY,
  `NO_COLOR=1`. The driver waits for the `mao › ` prompt, types `/status`, waits for the answer to settle (2.5 s of
  silence), then signals the process, whose hook runs `global.gc()` and writes `process.memoryUsage()`.
- **Loaded chunks.** A separate run with `NODE_V8_COVERAGE` and a clean `^D`, so the coverage file lists every module the
  idle REPL imported; the chunk text is the byte size of the files under `dist/chunks/` it names. The coverage build
  costs heap (32.1 against 29.0 MB), so it carries the chunk counts and not the heap.

## 2026-11-30 11:05–11:25 — idle REPL after `/status` and a forced collection

| build                 | heapUsed MB (6 runs) | rss MB (6 runs) | loaded chunks | of them non-ASCII | loaded chunk text |
| --------------------- | -------------------: | --------------- | ------------: | ----------------: | ----------------- |
| `{compress,mangle}`   |              29.0 ×6 | 135.5 (112–137) |           128 |                44 | 2 229 177 B       |
| `+ codegen.asciiOnly` | 27.2–27.3 (med 27.3) | 133 (132–134)   |           128 |                 0 | 2 231 253 B       |

The whole emitted set, loaded or not: 241 of `dist/`'s 502 `.mjs` files held a non-ASCII byte (8 542 185 B), none does
now, and `dist/` grew 10 190 389 → 10 206 548 B (+16 159 B, +0.16 %).

The heap figure is exact across runs because it is a post-GC reading of the same module set; `rss` is not, and moves
with the load. `heapUsed` drops 1.7 MB, which is the 1 875 544 B of loaded chunk text that was UTF-16 (2 B per character)
becoming UTF-8 (1 B), and the 2 076 B the escapes add is why the loaded text is 0.09 % larger while the heap is smaller.

**Prompt and answer times are unchanged** in the sense that matters here: the two bundles differ only in escaped bytes of
the text they load. Measured, the prompt took 2 261–3 225 ms before and 2 239–4 420 ms after, the first
`/status` answer 2 274–3 241 against 2 254–4 439 ms — the spread across two bundles of the same code is larger than any difference between
them, so these runs say nothing about milliseconds. `bench/tti/cli.ts` is the place a wall-clock claim is made.

## What it does not measure, and the one observable it moves

- **A different home.** These numbers are one fresh scratch home, which loads 128 chunks. A home with more plugins on
  loads more chunk text, so the saving scales with the loaded source text (the planner's run with 268 loaded chunks and
  117 of them non-ASCII measured 46.1–46.4 → 42.6–42.9 MB). The ratio to expect is about the share of loaded chunk text
  that held non-ASCII, 84 % here.
- **`rss` on macOS.** The 80 MB idle budget is written against `phys_footprint`; `process.memoryUsage().rss` on Linux is
  not that number.
- **`RegExp.prototype.source`.** Escaping changes it for a non-ASCII pattern, which is the one observable a bundle can
  see. Nothing in `packages/` or `plugins/` reads `.source` off a regex (checked by grep before landing), and
  `apps/cli/src` has no `String.raw` template, whose raw quasis rolldown leaves as they are.
