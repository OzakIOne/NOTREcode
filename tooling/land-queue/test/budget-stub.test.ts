import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { serveLander } from './warm-lander.ts'

/** The same outer-gate variables `stub-parts.ts` plants; `warm-lander.sh`, which the stub sources, drops every other one a gate exports. */
const outerGate = {
  LANDER_CONFIG: '/nonexistent/lander.conf',
  LAND_MAX_WORKERS: '3',
  LAND_NO_SHARD: '1',
  LAND_VITEST_CACHE_DIR: '/nonexistent/vitest',
  LANDQ_TOKEN: 'outer-gate',
  RERUN_SHARDS: '/nonexistent/shards',
  SHARD_HOSTS_FILE: '/nonexistent/hosts.tsv',
  SHARD_LOCAL_MAX_WORKERS: '3',
}

/** `budget-stub.sh` runs every check of the budgeted gate in one bash; it ends `pass=32 fail=0` only when each one passed. */
describe('budgeted gate of the land queue', () => {
  it.effect(
    'asks for a budgeted selection, leaves a file out after enough green gates, and takes it back at its red',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const port = yield* serveLander
        const handle = yield* spawner.spawn(
          ChildProcess.make('bash', [new URL('./budget-stub.sh', import.meta.url).pathname], {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: { ...outerGate, WARM_LANDER_SERVED: String(port) },
            extendEnv: true,
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 'unbounded' },
        )
        assert.strictEqual(Number(code), 0, `${stdout}\n${stderr}`)
        assert.include(stdout, 'pass=32 fail=0')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Every check is a whole fake gate: 19 s on a fleet host at load 38-79, and 53 to 99 s before the lander was served.
    120_000,
  )
})
