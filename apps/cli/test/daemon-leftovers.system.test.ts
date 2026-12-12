import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The shared terminal server (`mao server run`, the daemon a terminal starts on demand) leaves a process behind that no
 * thread owns: `leftovers.list` has to name it, and its own slot files are the only place `mao server status` reads it
 * from. So the daemon records itself in the installation's ownership ledger with its pid and command line, and drops the
 * record again when it stops cleanly — a daemon that was killed keeps it, which is the leftover worth reporting.
 *
 * The test starts the real `mao` twice on a fresh home: `server run` for the daemon, `server stop` (a drain, the clean
 * stop a person uses) to let it exit. Only the pid this test started is signalled, and the daemon outlives nothing here:
 * its scope kills it if an assertion fails first.
 */

const main = new URL('../src/main.ts', import.meta.url)

/** One ledger row, narrowed to what this test checks: the fields the daemon writes and removal reads. */
const LedgerRecord = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  pid: Schema.NullOr(Schema.Int),
  command: Schema.NullOr(Schema.String),
  owner: Schema.Struct({ thread: Schema.NullOr(Schema.String), pid: Schema.NullOr(Schema.Int) }),
})

const decodeLedger = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(LedgerRecord)))

/** The rows of one installation's ownership ledger; an absent or half-written file reads as no rows yet. */
const ledgerOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file).pipe(Effect.option)
    if (Option.isNone(text)) return []
    return Option.getOrElse(decodeLedger(text.value), () => [])
  })

/**
 * Reads until `done` accepts the value, or the deadline passes; the last read is always answered. The ledger is a file
 * another process writes, so there is no Effect signal to wait on inside this one: the poll is the wait.
 */
const waitUntil = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean, timeoutMs: number): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
    const loop = (): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        const value = yield* read
        if (done(value) || (yield* Clock.currentTimeMillis) >= deadline) return value
        // oxlint-disable-next-line maocode/no-wall-clock-in-tests -- the file is written by another process; no signal reaches this one
        yield* Effect.sleep('100 millis')
        return yield* loop()
      })
    return yield* loop()
  })

describe('the shared server and the ownership ledger', () => {
  it.live(
    'a daemon records itself with its pid, and a clean stop drops the record',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const entry = yield* path.fromFileUrl(main)
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-daemon-leftovers-' })
          // A short project-idle window is the daemon's tick (half of it): the drain then takes about a second instead of
          // the five a default tick does, while the idle window stays long enough that the daemon never exits on its own.
          const env = { NOTRECODE_HOME: home, NOTRECODE_SHARED_SERVER_IDLE_MS: '60000', NOTRECODE_SHARED_SERVER_PROJECT_IDLE_MS: '2000' }
          const mao = (args: ReadonlyArray<string>) =>
            spawner.spawn(
              ChildProcess.make(globalThis.process.execPath, [entry, ...args], {
                env,
                extendEnv: true,
                stdin: 'ignore',
                stderr: 'pipe',
                killSignal: 'SIGKILL',
              }),
            )
          const daemon = yield* mao(['server', 'run'])
          const pid = Number(daemon.pid)
          // Its own words are the slot log in a real installation; here they are drained so the pipe never fills.
          yield* Effect.forkScoped(Stream.runDrain(daemon.stderr))

          const file = path.join(home, 'leftovers', 'owners.json')
          const id = `owned:server/${pid}`
          const rows = yield* waitUntil(ledgerOf(file), entries => entries.some(entry => entry.id === id), 20_000)
          const record = rows.find(entry => entry.id === id)
          assert.isDefined(record, `the daemon wrote no ${id} record; the ledger holds ${JSON.stringify(rows)}`)
          assert.strictEqual(record?.kind, 'server')
          assert.strictEqual(record?.pid, pid)
          assert.match(record?.command ?? '', /server run/u, 'the command line removal proves before signalling the pid')
          // Nobody in particular started it and it serves no thread: its own pid is the owner a scan judges.
          assert.deepInclude(record?.owner, { thread: null, pid })

          // `mao server stop` drains it: the daemon exits on its own, which is the clean stop that drops the record.
          const stop = yield* mao(['server', 'stop'])
          assert.strictEqual(Number(yield* stop.exitCode), 0)
          assert.strictEqual(Number(yield* daemon.exitCode), 0, 'a drained daemon exits 0')
          const after = yield* waitUntil(ledgerOf(file), entries => !entries.some(entry => entry.id === id), 10_000)
          assert.isFalse(
            after.some(entry => entry.id === id),
            'a clean stop drops the record it wrote',
          )
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
