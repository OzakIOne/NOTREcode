/**
 * Boot time of the local profile (config, SQLite, kernel with the built-ins, recovery forked) on a fresh home.
 * `node packages/runtime/bench/boot.ts [runs] [pluginLoad]`; pluginLoad is `off` (one-shot CLI) or `once` (plugin host).
 * The first boot of a process includes module evaluation and migrations; later boots reuse the home (warm).
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ConfigProvider, Console, Effect, FileSystem, Layer, Stdio } from 'effect'

const bench = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const runs = Number(argv[0] ?? 20)
  const pluginLoad = argv[1] === 'once' ? 'once' : 'off'
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'maocode-boot-' })

  const importStart = performance.now()
  const { local, Runtime } = yield* Effect.promise(() => import('../src/index.ts'))
  const importMillis = performance.now() - importStart

  const bootOnce = Effect.gen(function* () {
    const runtime = yield* Runtime
    return (yield* runtime.info).bootMillis ?? Number.NaN
  }).pipe(
    Effect.provide(
      local({ project: null, pluginLoad }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))),
      ),
    ),
  )

  const samples: Array<number> = []
  // Boots run one after another on purpose: each sample is one cold-to-ready boot of the same home.
  for (let index = 0; index < runs; index++) {
    const start = performance.now()
    const reported = yield* bootOnce
    samples.push(performance.now() - start)
    if (index === 0) yield* Console.log(`first boot: ${samples[0]?.toFixed(1)} ms wall, ${reported} ms reported (migrations, first module evaluation)`)
  }

  const warm = samples.slice(1).toSorted((a, b) => a - b)
  const at = (q: number) => warm[Math.min(warm.length - 1, Math.floor(q * warm.length))]?.toFixed(1)
  yield* Console.log(`import @maocode/runtime: ${importMillis.toFixed(1)} ms`)
  yield* Console.log(`warm boot (pluginLoad=${pluginLoad}, ${warm.length} runs): median ${at(0.5)} ms, p95 ${at(0.95)} ms, min ${warm[0]?.toFixed(1)} ms`)
})

bench.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
