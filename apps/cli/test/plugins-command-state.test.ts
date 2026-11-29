import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * QA 2026-11-28, M4: `mao hello greet Ada` on a disabled plugin answered `unknown command "hello"` with a line about
 * plugin commands in general, and a plugin whose file failed to load answered `hello.greet: UnknownOperation` with
 * `Run mao ops`. Neither named the plugin, and neither said how to get it back.
 */

const manifest = {
  'maocode.plugin.json': JSON.stringify({
    id: 'greeter',
    name: 'Greeter',
    description: 'Greets people.',
    version: '1.0.0',
    entry: 'src/greeter.ts',
    capabilities: { operations: ['greeter.greet'] },
  }),
  'src/greeter.ts': `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'

const greet = defineOperation({
  id: 'greeter.greet',
  kind: 'query',
  description: 'Greets someone.',
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
})

export default definePlugin({
  id: 'greeter',
  version: '1.0.0',
  operations: [greet],
  setup: Effect.succeed([
    contribute(greet).impl({ name: 'greeter', run: input => Effect.succeed({ text: \`Hello \${input.name}\` }) }),
    exposeTools({ name: 'greeter', entries: [{ _tag: 'Tool', operation: 'greeter.greet', cli: { positional: ['name'] }, render: { _tag: 'Text', lines: ['{text}'] } }] }),
  ]),
})
`,
} as const

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

/** A plugin source directory inside this package, so its imports resolve the way an installed one's do. */
const writeSource = (source: string, overrides: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const [name, text] of Object.entries({ ...manifest, ...overrides })) {
      yield* fs.makeDirectory(path.dirname(path.join(source, name)), { recursive: true })
      yield* fs.writeFileString(path.join(source, name), text)
    }
  })

describe('a plugin command whose plugin is not serving', () => {
  live(
    'a disabled plugin names itself and the command that enables it, instead of "unknown command"',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.root, 'greeter-source')
        yield* writeSource(source)
        const installed = yield* mao(dirs, ['plugins', 'install', source, '--disabled', '--grant', 'trusted', '--yes'])
        assert.isTrue(installed.success, installed.output)

        const refused = yield* mao(dirs, ['greeter', 'greet', 'Ada'])
        assert.isFalse(refused.success, refused.output)
        assert.strictEqual(refused.exitCode, 2, 'a usage failure, as every unknown command is')
        assert.include(refused.failure?.message ?? '', 'greeter plugin is disabled')
        assert.include(refused.failure?.hint ?? '', 'mao plugins enable greeter')
        assert.include(refused.failure?.hint ?? '', 'mao plugins update greeter', 'and how to reinstall it when enabling does not help')
        assert.notInclude(refused.failure?.message ?? '', 'Unexpected positional arguments')
      }),
    120_000,
  )

  live(
    'a plugin whose file fails to load points at plugins history and plugins update',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.root, 'greeter-source')
        yield* writeSource(source)
        const installed = yield* mao(dirs, ['plugins', 'install', source, '--grant', 'trusted', '--yes'])
        assert.isTrue(installed.success, installed.output)

        // The installed entry throws on import: the next generation cannot serve greeter.greet, and the command table
        // still lists it (the cached manifest), so the call reaches the kernel and resolves nothing.
        const fs = yield* FileSystem.FileSystem
        yield* fs.writeFileString(path.join(dirs.home, 'plugins', 'greeter', 'greeter.plugin.ts'), 'throw new Error("broken on purpose")\n')

        const refused = yield* mao(dirs, ['greeter', 'greet', 'Ada'])
        assert.isFalse(refused.success, refused.output)
        assert.strictEqual(refused.failure?.message, 'That command is not available in this installation.')
        assert.notInclude(refused.failure?.message ?? '', 'greeter.greet', 'the sentence never names the operation id')
        assert.include(refused.failure?.hint ?? '', 'mao plugins history')
        assert.include(refused.failure?.hint ?? '', 'mao plugins update greeter')
      }),
    120_000,
  )
})
