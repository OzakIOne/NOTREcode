import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `--frozen-install` lets a run's passes serve other checkouts, and the cache takes the caller's word for it. So the
 * callers are listed: each one installs `node_modules` from the frozen lockfile in the same run, before it passes the flag.
 */
// deferred-system.sh runs right after main-check's prepareScript ran `pnpm install --frozen-lockfile` in the same remote run.
const callers = ['tooling/cache/worker.ts', 'tooling/land-queue/deferred-system.sh', 'tooling/land-queue/land-git.sh', 'tooling/land-shard/shard-unit.ts']
/** The flag's own definition, and what tests it. */
const own = ['tooling/cache/main.ts', 'tooling/cache/test/', 'tooling/land-shard/test/']

describe('--frozen-install', () => {
  it.effect('is passed by the listed callers only', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      // A shard's copy is a fresh repository with an empty index: only `--untracked` finds its files.
      const args = ['grep', '--untracked', '-l', '-F', '-e', '--frozen-install', '-e', 'frozenInstall: true', '--', '.', ':(exclude)*.md']
      const found = yield* spawner.string(ChildProcess.make('git', args, { cwd: [import.meta.dirname, '../../..'].join('/'), stdin: 'ignore' }))
      const files = found
        .trim()
        .split('\n')
        .filter(file => !own.some(prefix => file.startsWith(prefix)))
      assert.deepStrictEqual(
        files.sort(),
        callers,
        'a new caller shares its passes with every host: it must run pnpm install --frozen-lockfile itself first, then join the list here',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
