import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, type Scope } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { configGet, configSet } from '../src/contracts.ts'

/**
 * A plugin's own setting is that plugin's: a person sets it through `config.set`, the runtime applies the write as the
 * next generation, and every read after it sees the value. A plugin's overrides live in one such setting
 * (`texts.overrides`), so `config.export` carries them and "what differs from the defaults" lists them
 * (`plans/work/i18n.md`, "Layers and overrides").
 */

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtins = withConfigBuiltin(await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer))))

const person = withInvocation(human('local', { correlationId: 'config-generation' }))

/** A runtime over a scratch home whose `config.json` is empty, and a kernel that writes and reads through it. */
const booted = <A, E>(use: Effect.Effect<A, E, Kernel | FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-generation-' })
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), '{}')

    return yield* use.pipe(
      Effect.provide(
        local({ project: null, builtins: () => builtins, pluginLoad: 'off' }).pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))),
        ),
      ),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('a setting a plugin declares', () => {
  it.live(
    'keeps the value a person set for it through the generation the write applies',
    () =>
      booted(
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const before = yield* kernel.invoke(configGet, { key: 'threads.settleAfterHours' }).pipe(person)
          assert.strictEqual(before.settings[0]?.value, 6, 'the default before the write')

          const written = yield* kernel.invoke(configSet, { key: 'threads.settleAfterHours', value: 9 }).pipe(person)
          assert.deepInclude(written, { value: 9, scope: 'installation' })
          assert.notStrictEqual(written.live, null, 'the runtime applied the write as a new generation')

          const after = yield* kernel.invoke(configGet, { key: 'threads.settleAfterHours' }).pipe(person)
          assert.deepInclude(after.settings[0], { value: 9, source: 'installation' }, 'every read after the write sees it')
        }),
      ),
    20_000,
  )

  it.live(
    'refuses a key no plugin declares, instead of storing a value nothing reads',
    () =>
      booted(
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const refused = yield* Effect.flip(kernel.invoke(configSet, { key: 'nowhere.count', value: 1 }).pipe(person))
          assert.strictEqual(refused._tag, 'ConfigKeyUnknown', 'a key naming no setting is refused, never written')
        }),
      ),
    20_000,
  )
})
