// oxlint-disable-next-line no-restricted-imports -- `module.enableCompileCache` has no Effect equivalent: it is the runtime's own V8 compile cache, and no Effect service compiles a module.
import { enableCompileCache as enableNodeCompileCache } from 'node:module'
// oxlint-disable-next-line no-restricted-imports -- the cache's own directory, leased at boot: no Effect service runs before the first chunk of a CLI start.
import { mkdirSync, rmdirSync, writeFileSync } from 'node:fs'

/** A source checkout's key: no build id, and a bundle's run must never delete it. */
const sourceKey = 'source'

/**
 * Turns Node's module compile cache on for this process, storing it under `<root>/<build>`, and answers that directory.
 *
 * From a source checkout Node strips TypeScript (amaro, compiled to wasm) and compiles every module on every run: 678 ms
 * of strip in a `threads list`, 1 180 ms in a `notre tui`. The cache keeps the compiled bytes on disk, keyed by each file's
 * content hash, so the second run strips nothing and compiles almost nothing, and an edited file simply misses. Nothing
 * here adds a key of its own: a cache entry must never outlive the source it came from.
 *
 * Measured on the sources of this checkout (Linux x86-64, 12 cores, Node 24.21.0, load 16.3–19.2, A/B interleaved, the
 * cached side primed once): `notre --help` 1 095 → 804 ms and `notre threads list` 4 095 → 3 023 ms, while `notre --version`
 * stays 318 → 315 ms because it loads nothing. Profiled (`node --cpu-prof`), `--help` went 1 265 samples to 833 and the
 * strip-and-compile frame `compileSourceTextModule` 141 samples of self time to 38; the 4 `stripTypeScriptModuleTypes`
 * samples left are the entry's own modules, compiled before the cache is on.
 *
 * A shipped bundle changes less and still pays: the same matrix on the bundle (Linux x86-64, 12 cores, Node 24.21.0, load
 * 29–31, A/B interleaved, 10 runs each, CPU time of the child) reads `notre --help` 412 → 337 ms, `notre config get` 1 421 →
 * 1 320 ms and `notre status` 2 629 → 2 410 ms; the first run into an empty cache costs 7–15 % more than no cache at all,
 * once per build. So a bundle's cache lives under its own build id (`apps/cli/build.ts` stamps one into every chunk that
 * names it): an update reads an empty directory instead of a previous build's entries, and Leftovers budgets inactive builds. `source` is a key of its own so a checkout that alternates a source run
 * and a bundle run keeps both.
 *
 * It only covers modules compiled after the call, so an entry point calls it before it loads its first chunk
 * (`apps/cli/src/main.ts`). Everything about it is best effort, which is why a failure is swallowed: a read-only home, a
 * full disk or a runtime without the API leaves the process exactly as slow as it was, never broken.
 *
 * Bun compiles its own way and has no such cache; a caller skips this there.
 */
export const enableCompileCache = (options: { readonly root: string; readonly build?: string | undefined }): string => {
  const directory = `${options.root}/${options.build ?? sourceKey}`

  try {
    // Leftovers holds the same lock while rechecking readers. A busy lock means this run skips the cache.
    // Leave the marker through process exit, when Node flushes its cache. A reused pid conservatively keeps it.
    if (options.build !== undefined) {
      mkdirSync(options.root, { recursive: true })
      const lock = directory + '.lock'
      mkdirSync(lock)
      try {
        mkdirSync(directory, { recursive: true })
        writeFileSync(directory + '/.reader-' + process.pid, '')
      } finally {
        rmdirSync(lock)
      }
    }
    // Node reports a directory it refused to use in `status`, and throws only for an argument it cannot read.
    enableNodeCompileCache({ directory })
  } catch {
    return directory
  }
  return directory
}
