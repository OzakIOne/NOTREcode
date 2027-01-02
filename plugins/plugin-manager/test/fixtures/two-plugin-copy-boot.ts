import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { builtin, local, type BuiltinPlugin } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { ConfigProvider, Effect, Layer, Schema } from 'effect'

/**
 * One start of an installation whose edited built-in never lets it finish: the record names a copy of `note` whose entry
 * returns two plugins, and the second one never answers its setup, so the kernel is still setting them up when the test
 * stops this process. What outlives the process is the mark that the copy is starting
 * (`<home>/plugin-trying/note.json`) with the lease this start keeps renewing while it waits
 * (`packages/runtime/src/builtin-overrides.ts`): a boot that reads it before that lease lapses runs the copy too, and one
 * that reads it after runs the built-in that ships.
 *
 * A copy imports the public API through the shims written beside it, so this start registers the very modules it runs, as
 * `notre serve` does. argv: <home>.
 */
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

/** The built-in the record's copy replaces: it loads nothing itself, so only the copy can serve during this start. */
const noteBuiltin: BuiltinPlugin = builtin({
  id: 'note',
  description: 'A note panel.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  load: async () => [],
})

const home = process.argv[2] ?? ''

/** Acquires the kernel, which sets every plugin of the copy up: the second one never answers, so this never comes back. */
const starting = Effect.service(Kernel).pipe(Effect.andThen(Effect.never))

Effect.runPromise(
  starting.pipe(
    Effect.provide(
      local({ project: null, pluginLoad: 'once', builtins: distribution => [...distribution, noteBuiltin] }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))),
      ),
    ),
  ),
).catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`)
  process.exitCode = 1
})
