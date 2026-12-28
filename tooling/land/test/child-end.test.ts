import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import * as PlatformError from 'effect/PlatformError'
import { ChildProcess } from 'effect/process'
import { ChildEnd } from '../child-end.ts'

const ended = (command: string, args: ReadonlyArray<string>, cwd = '.') =>
  Effect.scoped(Effect.flatMap(ChildProcess.make(command, args, { cwd, stdout: 'ignore', stderr: 'ignore' }), ChildEnd.code))

const refusedWith = (code: string) =>
  PlatformError.systemError({ _tag: 'Unknown', module: 'ChildProcess', method: 'spawn', cause: Object.assign(new Error(`spawn ${code}`), { code }) })

describe('ChildEnd', () => {
  it.live("gives a child's own code, and 128 plus the signal for one that was killed", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* Effect.all([ended('sh', ['-c', 'exit 7']), ended('sh', ['-c', 'kill -9 $$']), ended('sh', ['-c', 'kill -15 $$'])], { concurrency: 3 }),
        [7, 137, 143],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  // `node --run` answers 0 for a script a signal ended, so a killed typecheck landed as a green one.
  it.live('runs a package script so that its kill is seen, with its arguments', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-child-end-' })
      yield* fs.writeFileString(`${cwd}/package.json`, JSON.stringify({ scripts: { dies: 'kill -9 $$', takes: `sh -c 'test "$1" = "a b"' sh` } }))
      const run = (...args: ReadonlyArray<string>) =>
        Effect.flatMap(ChildEnd.direct({ command: 'node', args: ['--run', ...args], cwd }), direct => ended(direct.command, direct.args, cwd))
      assert.deepStrictEqual(yield* Effect.all([run('dies'), run('takes', '--', 'a b'), run('takes', '--', 'other')]), [137, 0, 1])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('leaves every other command, and a script package.json does not name, as it is', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-child-end-' })
      for (const args of [
        ['tool.ts', '--run'],
        ['--run', 'missing'],
      ])
        assert.deepStrictEqual(yield* ChildEnd.direct({ command: 'node', args, cwd }), { command: 'node', args })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('blames the host for several parts only when it ended every red one', () => {
    assert.strictEqual(ChildEnd.combine([0, 0]), 0)
    assert.strictEqual(ChildEnd.combine([0, 137, 71]), 137)
    assert.strictEqual(ChildEnd.combine([137, 1]), 1)
    assert.strictEqual(ChildEnd.combine([134]), 1)
  })

  it('tells a crash from a finding, also beside one', () => {
    assert.deepStrictEqual([0, 1, 2, 71, 124, 127, 128, 134, 137, 139].filter(ChildEnd.crashed), [71, 128, 134, 137, 139])
    assert.strictEqual(ChildEnd.crashOf([0, 1, 139]), 139)
    assert.isUndefined(ChildEnd.crashOf([0, 1, 2]))
    assert.include(ChildEnd.crashText({ code: 139, host: undefined }), 'this host (exit 139)')
  })

  it('takes no memory and no free process for a refused start, and a missing tool for the fault it is', () => {
    assert.deepStrictEqual(
      ['ENOMEM', 'EAGAIN', 'ENOENT'].map(code => ChildEnd.spawnRefused(refusedWith(code))),
      [true, true, false],
    )
  })
})
