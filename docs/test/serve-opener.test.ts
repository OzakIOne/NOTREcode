import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Deferred, Effect, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * plans/17 DOC1: `pnpm run docs:serve` opening a tab was only ever tested with `BROWSER=/usr/bin/true`, so the branch a
 * person without a working opener reads was never run — `browser: could not open it with …`. This starts the real server
 * with `BROWSER=/nonexistent`, so the spawn fails the way a missing opener fails, and reads the line it prints.
 */

/** `node docs/src/serve.ts --port 0` with `env`, killed when the scope closes: the URL it prints, and the `browser:` line. */
const servingDocs = (env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const script = path.join(import.meta.dirname, '..', 'src', 'serve.ts')
    const child = yield* spawner.spawn(ChildProcess.make(host.execPath, [script, '--port', '0'], { stdin: 'ignore', env, extendEnv: true }))
    const url = yield* Deferred.make<string>()
    const browser = yield* Deferred.make<string>()
    yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
    yield* Effect.forkScoped(
      child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach(line =>
          Effect.gen(function* () {
            const address = /^docs: (http:\/\/\S+)/u.exec(line)?.[1]
            if (address !== undefined) yield* Deferred.succeed(url, address)
            if (line.startsWith('browser: ')) yield* Deferred.succeed(browser, line)
          }),
        ),
      ),
    )
    const base = yield* Effect.raceFirst(
      Deferred.await(url),
      child.exitCode.pipe(Effect.flatMap(code => Effect.fail(new Error(`docs/src/serve.ts exited with ${code} before printing a URL`)))),
    )
    // A missing line is a failure of this test, not a wait: the branch's whole point is that it prints one.
    const line = yield* Deferred.await(browser).pipe(Effect.timeoutOption('30 seconds'))
    return { base, line: Option.getOrThrowWith(line, () => new Error('docs/src/serve.ts printed no `browser:` line within 30 s')) }
  })

describe('pnpm run docs:serve, when the opener cannot start', () => {
  // A real server process and a real failed spawn (docs/site/dist is built first when missing: tens of seconds).
  it.live(
    'says the opener could not start, names the command and the URL, and leaves the server serving',
    () =>
      Effect.gen(function* () {
        const served = yield* Effect.scoped(servingDocs({ NOTRECODE_OPEN: '1', BROWSER: '/nonexistent' }))
        assert.strictEqual(
          served.line,
          `browser: could not open it with /nonexistent: open ${served.base} yourself, or set BROWSER=<command> (NOTRECODE_OPEN=0 stops trying)`,
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    240_000,
  )
})
