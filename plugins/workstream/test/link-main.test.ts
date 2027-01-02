import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { workstreamLink } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'
import { makeScratchRepository } from './work-fixture.ts'

/**
 * A served project's checkout can be days behind main, so an item written since was refused as unknown: about
 * a third of the link calls of one week (2026-12-26).
 */
describe('linking an item the checkout does not hold', () => {
  it.effect('finds it on main, says so, and starts no jj process while the repository stands still', () =>
    Effect.gen(function* () {
      const scratch = yield* makeScratchRepository({ 'notes.md': ['# Notes', '', '- [ ] Fold ^dddd0001'] })
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const jj = (...args: ReadonlyArray<string>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make('jj', args, { cwd: scratch.root, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', extendEnv: true }),
            )
            assert.strictEqual(Number(yield* handle.exitCode), 0, `jj ${args.join(' ')}`)
          }),
        )
      // The scratch repository has no remote, so jj cannot tell which bookmark is its trunk.
      yield* jj('config', 'set', '--repo', 'revset-aliases."trunk()"', 'main')
      yield* jj('new', 'base')

      const commands: Array<string> = []
      const recording = ChildProcessSpawner.ChildProcessSpawner.of({
        ...spawner,
        spawn: command =>
          Effect.suspend(() => {
            commands.push(command._tag === 'StandardCommand' ? [command.command, ...command.args].join(' ') : command._tag)
            return spawner.spawn(command)
          }),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const link = (...nodes: readonly [string, ...ReadonlyArray<string>]) => kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes })

        const first = yield* link('aaaa0002', 'aaaa0003')
        assert.deepStrictEqual(first.sources, [
          { id: 'aaaa0002', source: 'checkout' },
          { id: 'aaaa0003', source: 'main' },
        ])
        assert.deepStrictEqual(first.nodes.map(node => node.id).toSorted(), ['aaaa0002', 'aaaa0003'])
        assert.deepStrictEqual(
          commands.filter(command => command.includes('fetch')),
          [],
        )

        const before = commands.length
        yield* link('aaaa0003')
        assert.deepStrictEqual(commands.slice(before), [])

        const headless = yield* Effect.flip(link('dddd0001'))
        assert.include(headless.message, 'dddd0001 is in plans/work/notes.md, which is no work file')
        const unknown = yield* Effect.flip(link('eeee0001'))
        assert.include(unknown.message, 'here or on main')
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recording), Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('answers that main was not checked when jj does not come back, never that the item does not exist', () =>
    Effect.gen(function* () {
      const scratch = yield* makeScratchRepository()
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const asked = yield* Deferred.make<void>()
      // Another agent holds the repository's lock: jj starts and never answers.
      const waiting = ChildProcessSpawner.ChildProcessSpawner.of({
        ...spawner,
        spawn: () => Effect.andThen(Deferred.succeed(asked, undefined), Effect.never),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const link = yield* Effect.forkChild(Effect.flip(kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes: ['eeee0001'] })))
        yield* Deferred.await(asked)
        yield* TestClock.adjust('3 seconds')
        const refused = yield* Fiber.join(link)
        assert.include(refused.message, 'eeee0001: not in the files of this project, and not checked on main')
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, waiting), Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
