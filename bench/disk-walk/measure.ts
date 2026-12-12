#!/usr/bin/env node
/**
 * The disk walk measured on real roots, in its own process: no kernel, no SQLite, no server and no `~/.maocode`, so a
 * number here describes the walk and nothing else. Roots come from `NOTRECODE_BENCH_ROOTS` (colon-separated absolute
 * paths): a missing variable is an error, never a guessed home directory.
 *
 *   NOTRECODE_BENCH_ROOTS="$(ls -d /path/to/thread-workspaces/* | tr '\n' ':')" node bench/disk-walk/measure.ts
 *
 * Answers one JSON line: how many roots, files and folders the walk read, how long it took, and its errors.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Path, Schema } from 'effect'
import { walkRoots, type DiskRoot } from '../../plugins/disk/src/walk.ts'
import { DiskRoot as DiskRootSchema } from '../../plugins/disk/src/contracts.ts'

const rootsOf = (value: string | undefined): ReadonlyArray<DiskRoot> => {
  if (value === undefined || value.trim() === '') throw new Error('NOTRECODE_BENCH_ROOTS names the folders to walk (colon-separated absolute paths)')
  return value
    .split(':')
    .filter(path => path.trim() !== '')
    .map((dir, index) => {
      const path = dir.trim()
      const root = {
        id: `bench:${String(index)}`,
        path,
        label:
          path
            .split('/')
            .filter(part => part !== '')
            .at(-1) ?? path,
        kind: 'thread' as const,
        source: 'config' as const,
      }
      return Schema.decodeUnknownSync(DiskRootSchema)(root)
    })
}

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const roots = rootsOf(globalThis.process?.env?.['NOTRECODE_BENCH_ROOTS'])
  const started = Date.now()
  const maxFiles = Number(globalThis.process?.env?.['NOTRECODE_BENCH_MAX_FILES'] ?? '2000000')
  const walk = yield* walkRoots({ roots, maxFiles })
  const total = walk.roots.reduce((sum, usage) => sum + usage.sizeBytes, 0)
  const json = JSON.stringify({
    roots: roots.length,
    files: walk.files,
    dirs: walk.dirs,
    elapsedMs: Date.now() - started,
    walkElapsedMs: walk.elapsedMs,
    totalBytes: total,
    filesPerSecond: Math.round(walk.files / (Math.max(1, Date.now() - started) / 1000)),
    sharedBytes: walk.roots.reduce((sum, usage) => sum + usage.sharedBytes, 0),
    externalBytes: walk.roots.reduce((sum, usage) => sum + usage.externalBytes, 0),
    errors: walk.errors.length,
    truncated: walk.truncated,
    sample: walk.roots.slice(0, 3).map(usage => ({ label: usage.root.label, sizeBytes: usage.sizeBytes, uniqueBytes: usage.uniqueBytes, files: usage.files })),
    cwd: path.dirname(new URL(import.meta.url).pathname),
  })
  console.log(json)
})

Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer))).catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
