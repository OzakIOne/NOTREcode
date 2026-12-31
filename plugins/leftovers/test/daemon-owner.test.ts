import * as NodeServices from '@effect/platform-node/NodeServices'
import { checkout } from '@notrecode/cli-testing/checkout'
import { makeKernel } from '@notrecode/kernel/kernel'
import { assert, describe, it } from '@effect/vitest'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Clock, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { leftoversList, OwnedRecord } from '../src/contracts.ts'
import { leftoversPlugin } from '../src/index.ts'

/**
 * Who started the shared server: a `notre server run` daemon is detached from the terminal that asked for it, so the only
 * record of who wanted it is the ownership ledger. The daemon writes its row with the person whose CLI started it (the
 * login its environment names) — nobody served by a thread — and its own pid, which is what a later `leftovers.list`
 * judges: while that pid lives the row is owned, and once it is dead the row is the leftover nobody came back for.
 *
 * The test starts the real CLI once, on a fresh home, and signals only the pid it started.
 */

const decodeLedger = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(OwnedRecord)))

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
        // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the file is written by another process; no signal reaches this one
        yield* Effect.sleep('100 millis')
        return yield* loop()
      })
    return yield* loop()
  })

/** Stops one pid this test started, and waits until the operating system no longer lists it. */
const killAndWait = (pid: number) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
    })
    const deadline = (yield* Clock.currentTimeMillis) + 5_000
    const loop = (): Effect.Effect<void> =>
      Effect.gen(function* () {
        const alive = yield* Effect.sync(() => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        })
        if (!alive || (yield* Clock.currentTimeMillis) >= deadline) return
        // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- a just-signalled pid is the wait; no signal reaches this process
        yield* Effect.sleep('50 millis')
        return yield* loop()
      })
    return yield* loop()
  })

describe('who started the shared server daemon', () => {
  it.live(
    'the daemon records the person whose CLI started it, and leftovers.list names it once that pid is dead',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const entry = (yield* checkout).cliMain
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-daemon-owner-' })
          // `USER` is what the daemon names its starter from: a login, never the pid of the terminal that typed the
          // command (that pid is gone as soon as the terminal exits, which is the point of a shared server). A long idle
          // window keeps it up for the assertion.
          const env = {
            NOTRECODE_HOME: home,
            NOTRECODE_SHARED_SERVER_IDLE_MS: '60000',
            NOTRECODE_SHARED_SERVER_PROJECT_IDLE_MS: '2000',
            USER: 'ada',
          }
          const daemon = yield* spawner.spawn(
            ChildProcess.make(globalThis.process.execPath, [entry, 'server', 'run'], {
              env,
              extendEnv: true,
              stdin: 'ignore',
              stderr: 'pipe',
              killSignal: 'SIGKILL',
            }),
          )
          const pid = Number(daemon.pid)
          // Its own words are the slot log in a real installation; here they are drained so the pipe never fills.
          yield* Effect.forkScoped(Stream.runDrain(daemon.stderr))
          const file = path.join(home, 'leftovers', 'owners.json')
          const id = `owned:server/${pid}`
          yield* Effect.ensuring(
            Effect.gen(function* () {
              const rows = yield* waitUntil(ledgerOf(file), entries => entries.some(entry => entry.id === id), 30_000)
              const record = rows.find(entry => entry.id === id)
              assert.isDefined(record, `the daemon wrote no ${id} record; the ledger holds ${JSON.stringify(rows)}`)
              assert.strictEqual(record?.kind, 'server')
              assert.strictEqual(record?.pid, pid)
              // Who wanted it: the person whose CLI started it, serving no thread, so a scan judges the pid.
              assert.deepStrictEqual(record?.owner, { thread: null, by: { id: 'ada', kind: 'human' }, test: false, pid, since: record?.owner.since })
              assert.isFalse(record?.owner.test ?? true, 'a daemon a person starts is not a test run')

              // A killed daemon keeps its row: that is the leftover worth reporting.
              yield* killAndWait(pid)
              const kernel = yield* makeKernel([leftoversPlugin({ home, olderThanDays: 0 })]).pipe(Effect.provide(NodeServices.layer))
              const listed = yield* kernel.invoke(leftoversList, { kinds: ['owned'], olderThanDays: 0 })
              const item = listed.items.find(entry => entry.id === id)
              assert.isDefined(item, `leftovers.list named no ${id}; it named ${JSON.stringify(listed.items.map(entry => entry.id))}`)
              assert.isTrue(item?.ownerGone, 'a daemon whose owner pid is dead is the leftover nobody will come back for')
              assert.isTrue(item?.removable)
              assert.include(item?.detail ?? '', 'pid ' + String(pid))
            }),
            killAndWait(pid),
          )
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  )
})
