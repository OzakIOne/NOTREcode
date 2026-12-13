import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { checkout } from './checkout.ts'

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
          env: { HOME: home, NOTRECODE_HOME: home },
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
