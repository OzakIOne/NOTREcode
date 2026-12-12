import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape } from '@maocode/kernel'
import { runtimeInfo } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Stdio, Stream, Terminal } from 'effect'
import { commandBuiltins, invokedCommand } from '../src/exposed/command-boot.ts'
import { stdioOutput } from '../src/output.ts'
import type { Capability } from '../src/profile.ts'
import { type CliRequirements, withCliRuntime } from '../src/runtime.ts'

describe('the boot set a hand-written command derives', () => {
  it.effect('names the entries its operations need, and refuses when it is unsure', () =>
    Effect.gen(function* () {
      const derived = (command: ReadonlyArray<string>) => commandBuiltins({ command, bundled: true })
      for (const command of [['config', 'get'], ['usage'], ['skills', 'show']]) {
        const only = yield* derived(command)
        assert.isTrue(Option.isSome(only), `mao ${command.join(' ')} derives a boot set`)
        assert.includeMembers([...Option.getOrThrow(only)], ['runs', 'plugin-manager'])
      }
      // `runtime.info` describes what booted, so a narrowed boot would print a different list: never narrow it.
      assert.isTrue(Option.isNone(yield* derived(['status'])), 'status reads the booted set')
      // A mutation reruns no effect, a row that names no operation is any operation, and from sources the snapshot is the
      // last build's: all three boot everything.
      assert.isTrue(Option.isNone(yield* derived(['secrets', 'set'])), 'a mutation never narrows')
      assert.isTrue(Option.isNone(yield* derived(['threads', 'list'])), 'a generated command derives its own set')
      assert.isTrue(Option.isNone(yield* derived(['ops', 'run'])), 'a command that names no operation of its own never narrows')
      assert.isTrue(Option.isNone(yield* derived(['not-a-command'])), 'an unknown command narrows nothing')
      assert.isTrue(Option.isNone(yield* commandBuiltins({ command: ['config', 'get'], bundled: false })), 'a source checkout never narrows')
    }),
  )

  it('reads the command from argv, and never from a flag or its value', () => {
    assert.deepStrictEqual(invokedCommand(['config', 'get', '--json']), ['config', 'get'])
    assert.deepStrictEqual(invokedCommand(['status', '--remote']), ['status'])
    assert.deepStrictEqual(invokedCommand(['--help']), [])
    assert.deepStrictEqual(invokedCommand(['-p', 'summarize this']), [])
    assert.deepStrictEqual(invokedCommand([]), [])
  })
})

const environment = (dirs: { readonly home: string; readonly project: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { HOME: dirs.home, NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' } }),
    ),
    stdioOutput.pipe(Layer.provideMerge(Stdio.layerTest({ stdin: Stream.empty }))),
    Layer.succeed(
      Terminal.Terminal,
      Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Effect.die('not a terminal'),
        display: () => Effect.void,
      }),
    ),
  )

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-command-boot-' })
  const dirs = { home: path.join(root, 'home'), project: path.join(root, 'project') }
  yield* fs.makeDirectory(dirs.home, { recursive: true })
  yield* fs.makeDirectory(dirs.project, { recursive: true })
  return dirs
})

interface Case {
  readonly command: ReadonlyArray<string>
  readonly operation: string
  readonly capabilities: ReadonlyArray<Capability>
}

/** The same call, once on every enabled entry and once on the entries the command's row names. */
const compared = (options: Case) =>
  Effect.gen(function* () {
    const only = Option.getOrThrow(yield* commandBuiltins({ command: options.command, bundled: true }))
    const capabilities = options.capabilities
    const call = ({ kernel }: { readonly kernel: KernelShape }) => kernel.invokeEncoded(options.operation, {})
    const ids = ({ kernel }: { readonly kernel: KernelShape }) => Effect.map(kernel.invoke(runtimeInfo, {}), info => info.plugins.builtin)
    return {
      only,
      full: yield* withCliRuntime(call, { capabilities }),
      narrowed: yield* withCliRuntime(call, { capabilities, onlyBuiltins: only }),
      fullIds: yield* withCliRuntime(ids, { capabilities }),
      narrowedIds: yield* withCliRuntime(ids, { capabilities, onlyBuiltins: only }),
    }
  })

describe('a narrowed hand-written boot answers like the full one', () => {
  // Two boots per case (the full one and the narrowed one), each opening the scratch home's SQLite file.
  const live = (name: string, test: () => Effect.Effect<void, unknown, CliRequirements>) =>
    it.live(
      name,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* test().pipe(Effect.provide(environment(dirs)))
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      60_000,
    )

  live('config get and review list print what the full boot prints', () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<Case> = [
        { command: ['config', 'get'], operation: 'config.get', capabilities: ['config'] },
        { command: ['review', 'list'], operation: 'reviews.list', capabilities: [] },
      ]
      for (const each of cases) {
        const result = yield* compared(each)
        assert.deepStrictEqual(result.narrowed, result.full, `mao ${each.command.join(' ')} answers the same`)
        assert.isBelow(result.narrowedIds.length, result.fullIds.length, `mao ${each.command.join(' ')} boots fewer built-ins`)
        // Every entry its row derived is up; the boot may add one a derived entry requires (`reviews` requires `threads`).
        for (const id of result.only) assert.include(result.narrowedIds, id, `${id} was derived but not booted`)
      }
    }),
  )
})
