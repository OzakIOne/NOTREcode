import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, FileSystem, Option, Path, Schedule, Schema, Stream } from 'effect'
import type { ProcessLogEvent } from '../src/contracts.ts'
import { processesFollow, processesList, processesLogs, processesRestart, processesShutdown, processesStart, processesStop } from '../src/contracts.ts'
import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Registration } from '../src/protocol.ts'
import { installation, kernelWith, nodeCommand, script, shutdown, waitForLog } from './harness.ts'

const readRegistration = (fs: FileSystem.FileSystem, home: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = path.join(home, 'processes', 'supervisor.json')
    if (!(yield* fs.exists(file))) return undefined
    const text = yield* fs.readFileString(file)

    return Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(Registration))(text))
  })

const printer = 'console.log("ready")\nlet n = 0\nsetInterval(() => { n += 1; console.log(`tick ${n}`) }, 40)\n'

/**
 * These spawn real supervisors and real child processes: the claims are about surviving a kernel restart, killing a
 * process group and reattaching, which no in-process fake can prove. Starting a Node child costs 250–500 ms on a loaded
 * machine, so each test sizes its own deadline; the test body itself waits on log signals, never on a fixed sleep.
 */
describe('processes supervisor', () => {
  it.live(
    'starts a process, reads its log, is idempotent by name and stops it',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script(printer)
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* kernel.invoke(processesStart, { name: 'printer', command: nodeCommand(file), cwd: directory })
            assert.strictEqual(started.status, 'running')
            assert.strictEqual(started.command, nodeCommand(file))
            assert.isNumber(started.pid)
            assert.isTrue(yield* waitForLog(kernel, 'printer', 'tick 1'))

            const logs = yield* kernel.invoke(processesLogs, { name: 'printer', tail: 20 })
            assert.include(logs.text, 'ready')
            assert.strictEqual(logs.process.name, 'printer')
            assert.isAbove(logs.cursor, 0)

            // Idempotent by name: a second start returns the running record instead of a duplicate.
            const again = yield* kernel.invoke(processesStart, { name: 'printer', command: 'exit 1', cwd: directory })
            assert.strictEqual(again.startedAt, started.startedAt)
            assert.strictEqual(again.pid, started.pid)
            assert.deepStrictEqual(
              (yield* kernel.invoke(processesList, {})).map(record => record.name),
              ['printer'],
            )

            const stopped = yield* kernel.invoke(processesStop, { name: 'printer' })
            assert.strictEqual(stopped.status, 'stopped')
            if (started.pid !== null) assert.isFalse(yield* (yield* Host).isGroupAlive(started.pid))
            // The record and the log outlive the process.
            const after = yield* kernel.invoke(processesLogs, { name: 'printer', tail: 20 })
            assert.strictEqual(after.process.status, 'stopped')
            assert.include(after.text, 'ready')
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )

  it.live(
    'a process a person starts for a thread runs in the folder of that thread, unless the start names one',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script(printer)
        const { directory: other } = yield* script(printer)
        const folders = definePlugin({
          id: 'fixture-folders',
          version: '1.0.0',
          operations: [workspaceRoot],
          setup: Effect.succeed([
            contribute(workspaceRoot).impl({
              name: 'fixture',
              run: () => Effect.map(CurrentInvocation, ({ scope }) => ({ root: scope.thread === 't1' ? directory : home })),
            }),
          ]),
        })
        const kernel = yield* kernelWith(home, [folders])
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const start = (input: { readonly name: string; readonly thread?: string; readonly cwd?: string }) =>
              Effect.map(kernel.invoke(processesStart, { ...input, command: nodeCommand(file) }), ({ cwd, thread }) => ({ cwd, thread }))
            assert.deepStrictEqual(yield* start({ name: 'of-thread', thread: 't1' }), { cwd: directory, thread: 't1' })
            assert.deepStrictEqual(yield* start({ name: 'named', thread: 't1', cwd: other }), { cwd: other, thread: 't1' })
            assert.deepStrictEqual(yield* start({ name: 'of-none' }), { cwd: home, thread: null })
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )

  it.live(
    'a second kernel reattaches to the same supervisor: the process keeps running and its log survives',
    () =>
      Effect.gen(function* () {
        const { home, fs } = yield* installation
        const { file, directory } = yield* script(printer)
        const first = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* first.invoke(processesStart, { name: 'watcher', command: nodeCommand(file), cwd: directory })
            assert.isTrue(yield* waitForLog(first, 'watcher', 'tick 1'))
            const before = yield* readRegistration(fs, home)
            assert.isDefined(before)

            // A new kernel in the same test is what a harness restart looks like to the plugin: same home, new generation.
            const second = yield* kernelWith(home)
            yield* Effect.ensuring(
              Effect.gen(function* () {
                assert.isTrue(
                  yield* second
                    .invoke(processesList, {})
                    .pipe(Effect.map(records => records.some(record => record.name === 'watcher' && record.status === 'running'))),
                )
                assert.isTrue(yield* waitForLog(second, 'watcher', 'tick 3'))
                const stillRunning = yield* second.invoke(processesList, {})
                const record = stillRunning.find(entry => entry.name === 'watcher')
                assert.strictEqual(record?.pid, started.pid)
                // No second supervisor: the registration still names the first one.
                const after = yield* readRegistration(fs, home)
                assert.strictEqual(after?.pid, before?.pid)
                // The output printed before the restart is in the same log the new kernel reads.
                const logs = yield* second.invoke(processesLogs, { name: 'watcher', tail: 200 })
                assert.strictEqual(logs.process.pid, started.pid)
                assert.include(logs.text, 'tick 1')

                const stopped = yield* second.invoke(processesStop, { name: 'watcher' })
                assert.strictEqual(stopped.status, 'stopped')
                yield* shutdown(second)
                // The supervisor answers only once it removed its registration, released its lock and exited, so a start
                // that follows this call never races the supervisor it just shut down.
                const gone = yield* readRegistration(fs, home)
                assert.isUndefined(gone)
                const path = yield* Path.Path
                assert.isFalse(yield* fs.exists(path.join(home, 'processes', 'supervisor.lock')))
                if (before !== undefined) assert.isFalse(yield* (yield* Host).isAlive(before.pid))
              }),
              shutdown(second),
            )
          }),
          shutdown(first),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'follows a live process, then ends with a status once it is stopped',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script(printer)
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            yield* kernel.invoke(processesStart, { name: 'follower', command: nodeCommand(file), cwd: directory })
            // The snapshot can arrive before the script printed anything; take events until an append carries a tick.
            const collected = yield* kernel.stream(processesFollow, { name: 'follower', tail: 5 }).pipe(
              Stream.takeUntil(event => event._tag === 'Append' && /tick/u.test(event.text)),
              Stream.runCollect,
              Effect.timeoutOption(Duration.seconds(10)),
            )
            assert.isTrue(Option.isSome(collected))
            const events: ReadonlyArray<ProcessLogEvent> = [...Option.getOrElse(collected, (): ReadonlyArray<ProcessLogEvent> => [])]
            const [first] = events
            assert.strictEqual(first?._tag, 'Snapshot')
            if (first?._tag !== 'Snapshot') return
            assert.strictEqual(first.process.name, 'follower')
            const appended = events.filter(event => event._tag === 'Append' && /tick/u.test(event.text))
            assert.isAbove(appended.length, 0)
            const latest = events.at(-1)
            assert.isDefined(latest)
            if (latest === undefined || latest._tag === 'Status') return
            assert.isAbove(latest.cursor, first.cursor)

            yield* kernel.invoke(processesStop, { name: 'follower' })
            // Following a stopped process replays its tail and ends instead of hanging.
            const replayed = yield* kernel.stream(processesFollow, { name: 'follower', tail: 5 }).pipe(Stream.runCollect)
            const tags = [...replayed].map(event => event._tag)
            assert.deepStrictEqual(tags, ['Snapshot'])
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )

  it.live(
    'restart keeps one record with a new pid, and shutdown stops everything and removes the supervisor',
    () =>
      Effect.gen(function* () {
        const { home, fs } = yield* installation
        const { file, directory } = yield* script(printer)
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* kernel.invoke(processesStart, { name: 'restartable', command: nodeCommand(file), cwd: directory })
            assert.isTrue(yield* waitForLog(kernel, 'restartable', 'tick 1'))
            const restarted = yield* kernel.invoke(processesRestart, { name: 'restartable' })
            assert.strictEqual(restarted.status, 'running')
            assert.strictEqual(restarted.name, 'restartable')
            assert.notStrictEqual(restarted.pid, started.pid)
            assert.strictEqual(restarted.restarts, 0)
            assert.deepStrictEqual(
              (yield* kernel.invoke(processesList, {})).map(record => record.name),
              ['restartable'],
            )

            const result = yield* kernel.invoke(processesShutdown, { confirm: true })
            assert.deepStrictEqual(result.stopped, ['restartable'])
            const path = yield* Path.Path
            assert.isFalse(yield* fs.exists(path.join(home, 'processes', 'supervisor.json')))
            assert.strictEqual((yield* Effect.flip(kernel.invoke(processesStop, { name: 'ghost' })))._tag, 'ProcessNotFound')
          }),
          shutdown(kernel),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a process that exits on its own is reported as exited with its code',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script('console.log("done")\nprocess.exit(0)\n')
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            yield* kernel.invoke(processesStart, { name: 'once', command: nodeCommand(file), cwd: directory })
            assert.isTrue(yield* waitForLog(kernel, 'once', 'done'))
            // Polls the record until the supervisor reports the exit, then stops: no fixed sleep decides it.
            const exited = kernel.invoke(processesList, {}).pipe(
              Effect.map(records => records.find(entry => entry.name === 'once')?.status === 'exited'),
              Effect.repeat({ until: (done: boolean) => done, schedule: Schedule.spaced('50 millis'), times: 200 }),
            )
            assert.isTrue(yield* exited)
            const [record] = yield* kernel.invoke(processesList, {})
            assert.strictEqual(record?.status, 'exited')
            assert.strictEqual(record?.exitCode, 0)
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )

  it.live(
    'exits when its home is deleted',
    () =>
      Effect.gen(function* () {
        const { home, fs } = yield* installation
        const { file, directory } = yield* script(printer)
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* kernel.invoke(processesStart, { name: 'orphan', command: nodeCommand(file), cwd: directory })
            assert.isNumber(started.pid)
            const registration = yield* readRegistration(fs, home)
            assert.isDefined(registration)
            if (registration === undefined || started.pid === null) return
            const host = yield* Host
            // The supervisor polls its control directory under this home: deleting it leaves nothing to serve.
            yield* fs.remove(home, { recursive: true })
            const alive = yield* host
              .isAlive(registration.pid)
              .pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: alive => !alive }), Effect.timeoutOption(Duration.seconds(10)))
            assert.isFalse(alive.pipe(Option.getOrElse((): boolean => true)))
            // Its cleanup still runs: the process it supervised must not outlive it.
            const groupAlive = yield* host
              .isGroupAlive(started.pid)
              .pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: alive => !alive }), Effect.timeoutOption(Duration.seconds(10)))
            assert.isFalse(groupAlive.pipe(Option.getOrElse((): boolean => true)))
          }),
          shutdown(kernel),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'terminal notification escapes a process prints are stripped from processes.logs',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script(
          'process.stdout.write("build \\u001b]9;tests passed\\u0007ok\\n")\nprocess.stdout.write("\\u001b]777;notify;Dev;ready\\u001b\\\\done\\n")\n',
        )
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            yield* kernel.invoke(processesStart, { name: 'osc', command: nodeCommand(file), cwd: directory })
            assert.isTrue(yield* waitForLog(kernel, 'osc', 'done'))
            const logs = yield* kernel.invoke(processesLogs, { name: 'osc', tail: 10 })
            assert.include(logs.text, 'build ok\ndone\n')
            assert.notInclude(logs.text, '\u001b')
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )
})
