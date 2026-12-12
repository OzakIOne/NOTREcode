import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host, testOwnerVariable } from '@maocode/host'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { processPaths } from '../src/protocol.ts'

/**
 * A processes supervisor a test run started goes with that run. It is spawned detached so it outlives the command that
 * asked for it, which also let 31 scratch supervisors outlive killed test runs for days (2026-12-10). The run's pid
 * reaches it through `NOTRECODE_TEST_OWNER_PID` (`tooling/test-leaks/global.ts`); a stand-in owner process plays the run
 * here, so the test can kill it outright, the way a lander timeout kills vitest.
 */

const daemonEntry = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', 'src', 'supervisor', 'daemon.ts'))

/** Answers once `probe` holds, or `None` after `bound`: the probe is the signal, the schedule only how often to look. */
const within = (probe: Effect.Effect<boolean>, bound: `${number} seconds`) =>
  probe.pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: held => held }), Effect.timeoutOption(bound))

describe('a processes supervisor dies with the test run that owns it', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'exits once the owner pid is gone, though nothing closed its scope',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const host = yield* Host
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-supervisor-test-owner-' })
          const owner = yield* spawner.spawn(
            ChildProcess.make(globalThis.process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], {
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'ignore',
              killSignal: 'SIGKILL',
            }),
          )
          const supervisor = yield* spawner.spawn(
            ChildProcess.make(globalThis.process.execPath, [yield* daemonEntry, '--home', home], {
              cwd: home,
              env: { HOME: home, NOTRECODE_HOME: home, [testOwnerVariable]: String(owner.pid) },
              extendEnv: true,
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'ignore',
              // The test's own backstop: a supervisor this fix failed to stop is still killed when the scope closes.
              killSignal: 'SIGKILL',
            }),
          )
          const registration = processPaths(path, home).registration
          const registered = yield* within(fs.exists(registration).pipe(Effect.orElseSucceed(() => false)), '60 seconds')
          assert.isTrue(Option.isSome(registered), 'the supervisor registered itself while its owner lives')
          yield* owner.kill({ killSignal: 'SIGKILL' }).pipe(Effect.orDie)
          const exited = yield* supervisor.exitCode.pipe(Effect.orDie, Effect.timeoutOption('30 seconds'))
          assert.isTrue(Option.isSome(exited), 'the supervisor exits once the test run that owns it is gone')
          const gone = yield* within(
            Effect.map(host.isAlive(Number(supervisor.pid)), alive => !alive),
            '10 seconds',
          )
          assert.isTrue(Option.isSome(gone), 'and no pid of it survives')
          assert.isFalse(yield* fs.exists(registration), 'it went through its finalizers: the registration is gone')
        }).pipe(Effect.scoped),
      // A source supervisor boots SQLite on a cold, loaded machine in seconds; the exit follows within one owner poll.
      120_000,
    )
  })
})
