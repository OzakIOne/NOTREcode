import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it, vi } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { serveLander } from './warm-lander.ts'

/** A bound for a gate that hangs: a part takes a tenth of it on a loaded host. */
const timeout = 120_000

/** What a real gate may export to its tests: a stub that reads one of these judges the host, not its fake gate. */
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

interface Part {
  readonly part: string
  /** How many checks the part makes: one that ran fewer is red. */
  readonly checks: number
  /** A longer bound for a stub that runs many whole gates; the default is 120 s. */
  readonly timeoutMs?: number
}

/** One test per part of a stub beside this file that runs `land-git.sh`: the parts share nothing, so call it in `describe.concurrent`: they start in one round. */
export const stubParts = (stub: string, parts: Readonly<Record<string, Part>>) => {
  vi.setConfig({ maxConcurrency: Object.keys(parts).length })
  for (const [title, { part, checks, timeoutMs }] of Object.entries(parts))
    it.effect(
      title,
      () =>
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const port = yield* serveLander
          const handle = yield* spawner.spawn(
            ChildProcess.make('bash', [new URL(stub, import.meta.url).pathname, '-', part], {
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
          assert.include(stdout, `pass=${checks} fail=0`)
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      timeoutMs ?? timeout,
    )
}
