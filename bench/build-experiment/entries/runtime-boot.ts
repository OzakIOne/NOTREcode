/**
 * The bare runtime: import `@maocode/runtime`, boot the local profile once (config, SQLite, kernel, built-ins), read
 * `runtime.info`. Prints the time from process start to ready. `NOTRECODE_HOME` names the home.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Layer } from 'effect'
import { local, Runtime } from '../../../packages/runtime/src/index.ts'

const boot = Effect.gen(function* () {
  const runtime = yield* Runtime
  const info = yield* runtime.info
  yield* Console.log(JSON.stringify({ readyMs: performance.now(), bootMillis: info.bootMillis }))
})

await Effect.runPromise(boot.pipe(Effect.provide(local({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(NodeServices.layer)))))
