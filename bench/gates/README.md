# Gate wall times

Every gate that has to be green before a change lands, measured one at a time on this Mac (M1, Node 24, warm page
cache), three runs each, with `measure.sh`. Two trees: a clean checkout, and the same checkout after a comment is added
to one file of one plugin (`plugins/watchtower/src/catalog.ts`).

```sh
node --run typecheck                      # tsrs, through tooling/typecheck/main.ts since the rewrite below
node --run lint                           # lint-ratchet, then workspace cycles, then knip
node --run regen -- --check               # every generator's own check
node verification/src/scratch/main.ts map --check   # the feature map against the operation registry
node --run features:check                 # every plugin's features.json against the files it names
```

## Before

Milliseconds, three runs, median of the three.

| Gate                           | clean tree                  | after one plugin file changed |
| ------------------------------ | --------------------------- | ----------------------------- |
| `typecheck` (`tsrs --fast`)    | 1517, 1418, 1429 → **1429** | 1629, 1620, 1785 → **1629**   |
| `lint` (ratchet, cycles, knip) | 9710, 5598, 5636 → **5636** | 6182, 5704, 5357 → **5704**   |
| `regen -- --check`             | 7440, 7084, 6924 → **7084** | 7075, 6780, 7173 → **7075**   |
| `map --check`                  | 3448, 3956, 3355 → **3448** | 3531, 3449, 3290 → **3449**   |
| `features:check`               | 361, 370, 368 → **368**     | 329, 352, 371 → **352**       |

The first `lint` run pays a cold page cache; the other two are the number to compare against.

## After

Same machine, same two trees, cache cleared before the first run. `first` is the run that has to do the work (nothing
cached yet, or an input moved); `next` is the two runs after it.

| Gate               | clean tree, first → next | one plugin file changed, first → next |
| ------------------ | ------------------------ | ------------------------------------- |
| `typecheck`        | 1967 → **500, 501**      | 1959 → **517, 494**                   |
| `lint`             | 5772 → **5221, 5227**    | 5308 → **5239, 5251**                 |
| `regen -- --check` | 7375 → **887, 888**      | 7141 → **879, 889**                   |
| `map --check`      | 3154 → **757, 728**      | 3152 → **741, 748**                   |
| `features:check`   | 333 → **324, 318**       | 323 → **317, 322**                    |

Read it as: a repeated gate run on a tree that did not move costs 0.50 s (typecheck), 0.89 s (regen), 0.74 s (map)
instead of 1.43 s, 7.08 s and 3.45 s. A run that does have work is at or slightly above its old cost: typecheck pays
one hash and one extra process (1.96 s against 1.43 s), regen and map pay only a hash.

## Where the time went

1. `regen --check` (7.1 s) spawned five child processes, and the three that boot a kernel to read the operation
   registry (`packages/sdk`, `docs/reference`, `cli-exposed`) were most of it. Every run redid that work whether or not
   anything the generator reads changed.
2. `map --check` (3.4 s) was almost entirely `Registry.operations()`: three `mao` CLI processes on a fresh home, again
   regardless of what changed.
3. `typecheck` (1.4 s) was one `tsrs` process over the whole repository. `tsrs --help` offers no project scope: it takes
   `-p <project>` or files, and `-p` cannot be mixed with files (`error TS5042`). A narrowed tsconfig scoped to one
   plugin and its two dependencies typechecks in 0.33 s, but it checks the packages it lists plus what they import,
   never the packages that import them — which is exactly where a changed signature breaks. Package-scoped typechecking
   needed a reverse-dependency closure over the whole workspace graph, and the whole gate was 1.4 s; `node --run typecheck`
   now does that, at four checkers and with tsrs' incremental state ([bench/typecheck](../typecheck/README.md)).
4. `lint` (5.6 s) is three tools over the whole tree; cycles and knip already keep their own caches
   (`node_modules/.cache/knip`, jiti's transform cache), and the ratchet decodes every finding each run. Left alone:
   caching it would mean hashing the same 3000 files the tool reads, for a gate whose slowest step is the tool itself.
5. `features:check` (0.37 s) spawns nothing: it decodes ~200 `features.json` files and stats the files they name.
   Left uncached: hashing the proof paths it resolves would cost about what resolving them costs.

## What changed

Each gate that measured as repeated work now hashes its declared inputs and skips when nothing it reads changed
(`tooling/gate-cache`). The cache lives under `node_modules/.cache/maocode-gates` (never committed;
`NOTRECODE_GATE_CACHE_DIR` points it elsewhere), and `--no-cache` forces a run. A changed input always reruns the gate,
which `tooling/gate-cache/test/cache.test.ts` and `tooling/regen/test/regen.test.ts` pin.
