import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { checkout } from './checkout.ts'

/**
 * An executable that only exits 0, in a scratch directory off `PATH`, removed with the test scope. A CLI setting pointed
 * at it (`ai-accounts.cli.<kind>.binary`) makes the agents list count that CLI as installed on every host, whatever the
 * host itself has installed.
 */
export const stubCli = Effect.fn('stub cli write')(function* (name: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const binary = path.join(yield* fs.makeTempDirectoryScoped({ prefix: `notrecode-stub-${name}-` }), name)
  yield* fs.writeFileString(binary, '#!/bin/sh\nexit 0\n')
  yield* fs.chmod(binary, 0o755)

  return binary
})

/**
 * `notre` on a session's own home, as the CLI beside the running server: for the operations a page may not call (a
 * plugin's own writes, `threads.link`). Anything but exit 0 is the environment, not the behaviour under test.
 */
export const notreCli = Effect.fn('cli run')(function* (home: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const cliMain = (yield* checkout).cliMain

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(globalThis.process.execPath, [cliMain, ...args], {
          cwd: home,
          env: {
            HOME: home,
            NOTRECODE_HOME: home,
            NOTRECODE_COMPILE_CACHE: 'off',
            NOTRECODE_TEST_MACHINE_NAME: 'my-machine',
          },
          extendEnv: false,
          stdin: 'ignore',
        }),
      )
      const [code, output] = yield* Effect.all([handle.exitCode, handle.all.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      if (Number(code) !== 0) return yield* Effect.die(new Error(`notre ${args.join(' ')} exited ${code}: ${output}`))

      return output
    }),
  )
})

/**
 * A dev session's home put back to a first run: the dev config answers `approvals.mode`, so with any model connected
 * every required setup step reads done and the first-run card hides. A test of that card unsets it, as a new user has.
 */
export const clearApprovalsChoice = (home: string) => notreCli(home, ['config', 'unset', 'approvals.mode'])
