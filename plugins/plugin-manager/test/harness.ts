import * as NodeServices from '@effect/platform-node/NodeServices'
import type { Kernel } from '@maocode/kernel'
import { builtinPlugins, local, type ProfileOptions, type Runtime } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, type Schema } from 'effect'
import { pluginManagerBuiltin } from '../src/builtin.ts'

/** The runtime's built-ins plus this one, which hosts append. */
export const managerBuiltins = [...builtinPlugins, pluginManagerBuiltin]

/**
 * A fresh home and project inside this package: plugin files written there resolve `@maocode/kernel`, `@maocode/runtime`
 * and `effect` from this package's node_modules, as an installed plugin resolves them from the installation.
 */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(import.meta.dirname, '..', '.runtime', Math.random().toString(36).slice(2))
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  const sources = path.join(root, 'sources')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* fs.makeDirectory(sources, { recursive: true })
  return { root, home, project, sources }
})

/** One process lifetime on `home`, loading plugin files once like a one-shot CLI command. */
export const session = <A, E>(options: {
  readonly home: string
  readonly profile?: ProfileOptions
  /** Extra environment variables (PATH, a fake API key) the runtime sees; `NOTRECODE_HOME` is always `options.home`. */
  readonly env?: Readonly<Record<string, string>>
  readonly use: Effect.Effect<A, E, Kernel | Runtime | FileSystem.FileSystem | Path.Path>
}) =>
  options.use.pipe(
    Effect.provide(
      local({ project: null, pluginLoad: 'once', builtins: managerBuiltins, ...options.profile }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home, ...options.env } }))),
        ),
      ),
    ),
  )

/**
 * An installation that runs isolated plugins with the network anyway: the tests that use it claim something other than
 * the network denial, and a host that cannot take the network away (the GitHub runner forbids unprivileged user
 * namespaces) would refuse such a plugin at load. Call it on a home nothing has configured yet, before `session` boots.
 */
export const allowUnenforcedNetwork = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { isolationNetwork: { allowUnenforced: true } } }))
  })

/**
 * A minimal plugin source with one query (`<id>.ping` that answers its own id), for requirements a dependency must or
 * must not satisfy. It imports only `@maocode/kernel` and `effect`, so it needs no trust grant to load.
 */
export const writeFixture = (options: {
  readonly directory: string
  readonly id: string
  readonly version?: string
  readonly manifest?: Readonly<Record<string, Schema.Json>>
  /** The module's extra source: a `configSchema` export, more operations; it is appended to the generated plugin. */
  readonly source?: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const version = options.version ?? '1.0.0'
    yield* fs.makeDirectory(options.directory, { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'maocode.plugin.json'),
      JSON.stringify(
        {
          id: options.id,
          version,
          entry: 'src/plugin.ts',
          capabilities: { operations: [`${options.id}.ping`] },
          ...options.manifest,
        },
        null,
        2,
      ),
    )
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'plugin.ts'),
      `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
${options.source ?? ''}
const ping = defineOperation({ id: '${options.id}.ping', kind: 'query', description: 'Answers its plugin id.', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: '${options.id}',
  version: '${version}',
  operations: [ping],
  setup: Effect.succeed([contribute(ping).impl({ name: 'id', run: () => Effect.succeed('${options.id}') })]),
})
`,
    )
  })

/**
 * A plugin source: `greet.say` with a config Schema (`greeting`), read through `PluginControl.settingsOf`, and one
 * onboarding step. `requiresGreeting` makes `greeting` required, so its defaults are not a valid config.
 */
export const writeGreeter = (options: {
  readonly directory: string
  readonly version?: string
  readonly greeting?: string
  readonly requiresGreeting?: boolean
  /** `false`: the greeting step is the plugin's own setup, never the first run's. */
  readonly firstRun?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(options.directory, { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'maocode.plugin.json'),
      JSON.stringify(
        {
          id: 'greeter',
          name: 'Greeter',
          description: 'Greets people.',
          version: options.version ?? '1.0.0',
          entry: 'src/greeter.ts',
          config: 'configSchema',
          requires: { plugins: ['threads'] },
          capabilities: { operations: ['greet.say'], permissions: [] },
          onboarding: [
            {
              id: 'greeting',
              title: 'Choose a greeting',
              // Undefined is left out of the JSON: the step then says nothing, as a manifest without the key does.
              firstRun: options.firstRun,
              hint: 'Set the greeting: mao plugins configure greeter \'{"greeting":"hi"}\'',
              check: { operation: 'plugins.info', input: { id: 'greeter' }, path: 'config.greeting' },
              action: {
                operation: 'plugins.configure',
                input: { id: 'greeter', config: { greeting: '{{greeting}}' } },
                label: 'Save',
                prompts: [{ key: 'greeting', label: 'Greeting', default: 'hi' }],
              },
            },
          ],
        },
        null,
        2,
      ),
    )
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'greeter.ts'),
      `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { PluginControl } from '@maocode/runtime'
import { Effect, Schema } from 'effect'

export const configSchema = Schema.Struct({
  greeting: ${options.requiresGreeting === true ? 'Schema.String.check(Schema.isMinLength(1))' : 'Schema.optionalKey(Schema.String.check(Schema.isMinLength(1)))'},
  times: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
})

const greet = defineOperation({ id: 'greet.say', kind: 'query', description: 'Greets.', input: Schema.Struct({ name: Schema.String }), output: Schema.String })

export default definePlugin({
  id: 'greeter',
  version: '${options.version ?? '1.0.0'}',
  operations: [greet],
  setup: Effect.gen(function* () {
    const control = yield* PluginControl
    const config = Schema.decodeUnknownSync(configSchema)((yield* control.settingsOf('greeter')) ?? {})
    return [contribute(greet).impl({ name: 'hi', run: input => Effect.succeed(\`\${config.greeting ?? '${options.greeting ?? 'hello'}'} \${input.name}\`) })]
  }),
})
`,
    )
  })
