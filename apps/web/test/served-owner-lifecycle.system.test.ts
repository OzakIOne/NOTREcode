import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { platform } from './dev-session.ts'
import { servedBundle, startServe, startServeThroughLauncher } from './served-app.ts'

/**
 * A built scratch server dies with the test that launched it. The bundle proofs spawn real `mao serve` processes, and a
 * worker that dies — a cancelled run, a crashed file, a killed CI job — used to leave its server listening forever: the
 * child's stdin was `ignore`, so nothing in the server could notice its launcher was gone, and the only cleanup left was
 * a sweep that matched `mao serve :<port>` by title and age, which is a guess at ownership rather than a proof of it
 * (owner report, 2027-12: orphaned test servers after five emi reboots and a dozen Vibe gateway losses).
 *
 * The fix is a pipe, not a sweep: `NOTRECODE_TEST_OWNER_PIPE=1` tells the server its stdin pipe is the test that owns it,
 * and EOF there stops it through the ordinary finalizers (listener closed, home's claim released). Nothing here sends a
 * signal to another pid, matches a process by name or guesses a port. This proves the two ways the pipe goes away — the
 * launcher closing its writer and the launcher dying — and that an ordinary `mao serve`, whose stdin was closed all
 * along, keeps serving until its own scope ends.
 */

/** `mao serve`'s health route: the one surface that answers with no credential, so a stopped server shows as a refusal. */
const answers = (url: string) =>
  Effect.tryPromise(() => fetch(new URL('/health', url), { signal: AbortSignal.timeout(2000) }).then(response => response.ok)).pipe(
    Effect.orElseSucceed(() => false),
  )

/**
 * A bound on "and not eventually": the probe is asked again every 100 ms and the test stops at 60 s. No sleep decides
 * anything — the probe is the signal, the schedule only says how often to look.
 */
const until = (what: string, probe: Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    const held = yield* probe.pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: held => held }), Effect.timeoutOption('60 seconds'))
    if (Option.isNone(held)) return yield* Effect.die(new Error(`${what} had not happened 60 s later`))
  })

/** The pid `exitCode` answers with, or a failure naming what never happened. */
const exitWithin = (child: { readonly exitCode: Effect.Effect<number, unknown> }, what: string) =>
  Effect.gen(function* () {
    const code = yield* child.exitCode.pipe(Effect.orDie, Effect.timeoutOption('60 seconds'))
    if (Option.isNone(code)) return yield* Effect.die(new Error(`${what} was still running 60 s later`))
    return code.value
  })

describe('web: a built scratch server dies with the test that launched it', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'stops when its launcher closes the owner pipe, when its launcher dies, and never before on an ordinary stdin',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const host = yield* Host
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-served-owner-lifecycle-' })
          /** One isolated home and the empty directory the server runs from, as the other served proofs build them. */
          const place = (name: string) =>
            Effect.gen(function* () {
              const home = path.join(scratch, name, 'home')
              const outside = path.join(scratch, name, 'outside')
              for (const directory of [home, outside]) yield* fs.makeDirectory(directory, { recursive: true })
              return { home, outside }
            })
          const bundle = path.join(yield* servedBundle, 'mao.mjs')

          // 1. The launcher closes the writer it keeps — the server's stdin reaches EOF while the launcher still runs.
          const closing = yield* place('pipe-closed')
          const closed = yield* Effect.acquireRelease(startServe({ bundle, home: closing.home, cwd: closing.outside, env: {}, ownerPipe: true }), ({ child }) =>
            child.kill().pipe(Effect.ignore),
          )
          assert.isTrue(yield* answers(closed.url), 'the scratch server is serving before its pipe closes')
          yield* closed.closeOwnerPipe
          assert.strictEqual(
            yield* exitWithin(closed.child, 'the server whose owner pipe closed'),
            0,
            'EOF stops it the way a stop signal does: no failure, no signal to another pid',
          )
          assert.isFalse(yield* answers(closed.url), 'a closed server no longer answers on the port it bound')
          // The claim on the home went with it: another server may serve the same home, which a live claim would refuse.
          const reclaimed = yield* Effect.acquireRelease(startServe({ bundle, home: closing.home, cwd: closing.outside, env: {} }), ({ child }) =>
            child.kill().pipe(Effect.ignore),
          )
          assert.isTrue(yield* answers(reclaimed.url), 'the home can be served again after its owner pipe closed')

          // 2. The launcher is killed outright: its file descriptor closes with it, and the server still stops.
          const dying = yield* place('launcher-killed')
          const launched = yield* Effect.acquireRelease(startServeThroughLauncher({ bundle, home: dying.home, cwd: dying.outside, env: {} }), ({ launcher }) =>
            launcher.kill().pipe(Effect.ignore),
          )
          assert.isTrue(yield* answers(launched.url), 'the launcher got its server serving before it is killed')
          yield* launched.launcher.kill({ killSignal: 'SIGKILL' }).pipe(Effect.orDie)
          yield* until('the killed launcher exited', Effect.map(launched.launcher.isRunning, running => !running).pipe(Effect.orDie))
          yield* until(
            'the server of the killed launcher stopped answering',
            Effect.map(answers(launched.url), answered => !answered),
          )
          yield* until(
            'the server of the killed launcher exited',
            Effect.map(host.isAlive(launched.serverPid), alive => !alive),
          )
          const rehosted = yield* Effect.acquireRelease(startServe({ bundle, home: dying.home, cwd: dying.outside, env: {} }), ({ child }) =>
            child.kill().pipe(Effect.ignore),
          )
          assert.isTrue(yield* answers(rehosted.url), 'the home of a killed launcher can be served again')

          // 3. A server whose stdin was closed all along (an ordinary `mao serve`, stdin `ignore`) is untouched: it serves
          // until its own scope ends, so the fix cannot be "stop when stdin ends" applied to everyone.
          const ordinary = yield* place('ordinary')
          const plain = yield* Effect.acquireRelease(startServe({ bundle, home: ordinary.home, cwd: ordinary.outside, env: {} }), ({ child }) =>
            child.kill().pipe(Effect.ignore),
          )
          assert.isTrue(yield* answers(plain.url), 'a closed stdin is not an owner loss: the ordinary server serves')
          assert.isTrue(yield* Effect.orDie(plain.child.isRunning), 'and it is still the server this fixture holds')
          yield* plain.child.kill().pipe(Effect.ignore)
          yield* exitWithin(plain.child, 'the ordinary server this fixture stopped itself')
        }).pipe(Effect.scoped),
      // One shared bundle (built by whichever served file asks first) and four real servers booted, each proving its own
      // exit: cross-process work bounded by the same seven-minute budget as the other served proofs.
      300_000,
    )
  })
})
