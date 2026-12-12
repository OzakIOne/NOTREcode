import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { Cause, ConfigProvider, Effect, Exit, Fiber, FileSystem, Path } from 'effect'
import fixture, { held } from './fixtures/g2-held-tool.ts'

/**
 * The scratch plugin the tool-timing browser test holds a call with (`fixtures/g2-held-tool.ts`): its one tool answers the
 * moment the gate file appears, and a gate nobody writes fails the call loudly instead of holding the turn for a minute.
 * Both halves are proved here, in process, so the browser test does not carry a poll loop or a silent give-up.
 */

/** The gate the fixture waits for, and the budget it gives that wait: a short one keeps the failing half fast. */
const gateVariable = 'NOTRECODE_G2_GATE'
const timeoutVariable = 'NOTRECODE_G2_GATE_TIMEOUT_MS'

/** The seam `exposeTools` contributes to: the tool catalog's operation, owned by the mcp plugin in the dev app. */
const exposure = definePlugin({
  id: 'tools',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'exposed', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** The plugin as the dev process builds it: the two switches are the environment it reads them from. */
const kernelFor = (variables: Readonly<Record<string, string>>) =>
  makeKernel([exposure, fixture]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(variables))))

describe('the held tool’s gate', () => {
  it.live('fails loudly, naming the file and the wait, when nothing writes the gate', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'g2-held-tool-' })
      const file = path.join(scratch, 'never')
      const kernel = yield* kernelFor({ [gateVariable]: file, [timeoutVariable]: '200' })

      const exit = yield* Effect.exit(kernel.invoke(held, {}))
      assert.isTrue(Exit.isFailure(exit), 'a gate nobody writes is a failure, not a held call')
      const printed = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ''
      assert.include(printed, `file ${file} was not written within 200 ms`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('answers as released the moment the gate appears, without waiting out its budget', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'g2-held-tool-' })
      const file = path.join(scratch, 'released')
      const kernel = yield* kernelFor({ [gateVariable]: file, [timeoutVariable]: '60000' })

      // The write lands after the call started waiting, so the watcher releases it: no budget is waited out.
      const waiting = yield* Effect.forkScoped(kernel.invoke(held, {}))
      yield* fs.writeFileString(file, 'released')
      assert.deepEqual(yield* Fiber.join(waiting), { released: true })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
