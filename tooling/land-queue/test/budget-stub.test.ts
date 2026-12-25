import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** The same outer-gate variables `stub-parts.ts` clears, so the stub judges its fake gate and not this host. */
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

/** `budget-stub.sh` runs every check of the budgeted gate in one bash; it ends `fail=0` only when each one passed. */
describe('budgeted gate of the land queue', () => {
  it.effect(
    'asks for a budgeted selection, leaves a file out after enough green gates, and takes it back at its red',
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const handle = yield* spawner.spawn(
          ChildProcess.make('bash', [new URL('./budget-stub.sh', import.meta.url).pathname], {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: outerGate,
            extendEnv: true,
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 'unbounded' },
        )
        assert.strictEqual(Number(code), 0, `${stdout}\n${stderr}`)
        assert.include(stdout, 'fail=0')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    300_000,
  )
})
