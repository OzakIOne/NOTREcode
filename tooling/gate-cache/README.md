# @maocode/gate-cache

Do not redo a gate's work when nothing it reads changed. A gate declares the globs its answer depends on; this module
hashes the content of every file they select, and skips the run when the hash matches the key of its last green run.

## Use it

```ts
const outcome =
  yield *
  runCached({
    cache: { gate: 'regen docs/reference', root, globs: cacheInputsOf(entry), noCache: options.noCache },
    run: checkTheGenerator(),
  })
if (outcome.cached) yield * Console.log('docs/reference: skipped, its inputs and generated files are unchanged')
```

1. `runCached` skips the whole run: for a gate whose expensive step is a child process (`regen --check`, `typecheck`).
2. `cachedValue` skips one computation and returns the stored value: for a gate whose expensive step is one subprocess
   but whose cheap steps must still run (`map --check` reads the registry through three CLI boots, then resolves its own
   evidence paths every time).
3. `fingerprint` on its own, when the caller wants the key and not the cache.

## The rules

1. **A changed input always reruns the gate.** The key is a content hash of each selected file's path and bytes, never a
   timestamp, so a rewrite with the same bytes is a hit and one changed byte is a miss.
2. **Only a green run is recorded.** A red gate reruns every time until it is green; a skipped run never reports success
   it did not see.
3. **A gate's own outputs are inputs.** A generated file is hashed along with the sources that produce it, so a hand
   edit to one reruns its generator instead of being trusted.
4. **Globs are coarse on purpose.** One that matches too much only reruns the gate; one that matches too little is a
   wrong verdict. `node_modules` and `.git` are never walked.
5. **An input that cannot be read fails the gate** (`GateCacheFailure`) instead of being counted as unchanged.
6. **Nothing is committed.** The cache lives in `node_modules/.cache/maocode-gates`; `NOTRECODE_GATE_CACHE_DIR` points it
   elsewhere (the tests use a temporary directory) and `--no-cache` forces the run.

## Measured

Before/after per gate, on this Mac: [bench/gates/README.md](../../bench/gates/README.md).
