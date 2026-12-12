import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Path, Queue, Ref, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { logsCommand } from '../src/commands/logs.ts'
import { bufferedOutput, Output, type OutputShape } from '../src/output.ts'
import { scratch } from './harness.ts'

/**
 * `mao logs` (plans/activity-log.md chunk E): this home's shared server log, redacted and filtered, with `-f` following
 * what the daemon appends. The slot is one this test writes itself, so nothing is spawned and the clock is the test's
 * own: no sleeps, no wall-clock assertions.
 */

/** One started daemon's slot: the build and env key name its directory, `startedAt` decides which slot is newest. */
interface SlotFixture {
  readonly lines: ReadonlyArray<string>
  readonly build?: string
  readonly envKey?: string
  readonly startedAt?: number
}

/** The slot directory a started daemon leaves: `slotPaths` derives the log file from `build` and `envKey`. */
const writeSlot = (home: string, fixture: SlotFixture) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const build = fixture.build ?? 'source-abc'
    const envKey = fixture.envKey ?? 'k'
    const directory = path.join(home, 'servers', `${build}-${envKey}`)
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(
      path.join(directory, 'server.json'),
      JSON.stringify({
        schema: 2,
        pid: 4242,
        url: 'http://127.0.0.1:7331',
        build,
        builtAt: null,
        envKey,
        startedAt: fixture.startedAt ?? 1_700_000_000_000,
      }),
    )
    const file = path.join(directory, 'server.log')
    yield* fs.writeFileString(file, fixture.lines.join('\n'))
    return file
  })

/** The layer a `mao logs` run reads: the scratch home as this invocation's home, and an output sink the test keeps. */
const homeLayer = (options: { readonly home: string; readonly project: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_PROJECT: options.project } })),
  )

const run = (options: { readonly home: string; readonly project: string; readonly lines?: number; readonly level?: string }) =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const exit = yield* Effect.exit(
      logsCommand
        .logs({ process: undefined, lines: options.lines, follow: false, level: options.level, target: { _tag: 'Local' } })
        .pipe(Effect.provide(buffered.layer)),
    )
    return { exit, stdout: yield* buffered.stdout, stderr: yield* buffered.stderr }
  }).pipe(Effect.provide(homeLayer(options)))

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | FileSystem.FileSystem | Path.Path>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

describe('mao logs: the shared server log', () => {
  live(
    'prints the tail redacted, including a secret-looking value the daemon wrote',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const file = yield* writeSlot(dirs.home, {
          lines: [
            'level=info boot: shared server starting',
            'level=warn retrying the plugin host',
            'level=error request failed with token sk-proj-AbCdEfGhIjKlMnOpQrStUv',
          ],
        })
        const result = yield* run({ home: dirs.home, project: dirs.project })
        assert.isTrue(result.exit._tag === 'Success', 'a log file prints and exits 0')
        assert.include(result.stdout, '[REDACTED:api-key]', 'the key never reaches the terminal')
        assert.notInclude(result.stdout, 'sk-proj-AbCdEfGhIjKlMnOpQrStUv')
        assert.include(result.stdout, 'level=error request failed')
        assert.include(result.stderr, file, 'the header names the file it read')
      }),
    // Reading one scratch slot: a few file reads and no runtime boot.
    15_000,
  )

  live(
    'keeps only the lines at or above --level, and the last --lines lines',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeSlot(dirs.home, { lines: ['level=info one', 'level=error two', 'level=info three', 'no level at all'] })
        const errors = yield* run({ home: dirs.home, project: dirs.project, level: 'error' })
        assert.strictEqual(errors.stdout.trim(), 'level=error two')
        const last = yield* run({ home: dirs.home, project: dirs.project, lines: 1 })
        assert.strictEqual(last.stdout.trim(), 'no level at all')
      }),
    15_000,
  )

  live(
    'leads with the counts and the file, and names the older slot it did not read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // Two slots of one home: `mao logs` reads the newest start, so the other one's log is a source it skipped.
        const file = yield* writeSlot(dirs.home, { lines: ['level=info ready', 'level=warn slow'], startedAt: 1_700_000_000_200 })
        yield* writeSlot(dirs.home, { build: 'source-old', lines: ['level=info old build'], startedAt: 1_700_000_000_100 })
        const result = yield* run({ home: dirs.home, project: dirs.project })
        assert.isTrue(result.exit._tag === 'Success')
        // The rows stay the command's answer; the counts and the file it read are diagnostics.
        assert.strictEqual(result.stdout, 'level=info ready\nlevel=warn slow\n')
        const counts = result.stderr.indexOf('2 lines')
        assert.isAbove(counts, -1, 'the aggregate comes before the rows')
        assert.isAbove(result.stderr.indexOf(file), counts, 'the exact file link follows the counts')
        assert.include(result.stderr, '1 older shared server slot not read', 'the skipped source is named')
        assert.include(result.stderr, 'mao server status', 'and the command that lists the rest')
      }),
    15_000,
  )

  live(
    'says nothing is at or above --level, and names the flag that widens it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeSlot(dirs.home, { lines: ['level=info one', 'level=info two'] })
        const result = yield* run({ home: dirs.home, project: dirs.project, level: 'error' })
        assert.isTrue(result.exit._tag === 'Success')
        assert.strictEqual(result.stdout, '', 'a filter that keeps nothing prints no row')
        assert.include(result.stderr, 'nothing at or above error')
        assert.include(result.stderr, '2 lines are below it')
        assert.include(result.stderr, '--level info', 'the next action is the flag to drop or widen')
      }),
    15_000,
  )

  live(
    'an empty log names how it fills and how to watch it grow',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeSlot(dirs.home, { lines: [] })
        const result = yield* run({ home: dirs.home, project: dirs.project })
        assert.isTrue(result.exit._tag === 'Success')
        assert.include(result.stderr, 'the log is empty so far')
        assert.include(result.stderr, 'mao logs -f')
      }),
    15_000,
  )

  live(
    'with no shared server it names what to run instead and exits 0',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* run({ home: dirs.home, project: dirs.project })
        assert.isTrue(result.exit._tag === 'Success', 'nothing is broken: no server has started in this home yet')
        assert.include(result.stdout, 'No shared server')
        // The hint is a diagnostic line: it goes to stderr, so a script never reads it as the command's answer.
        assert.include(result.stderr, 'mao server status')
      }),
    15_000,
  )

  it.effect('follow prints what the daemon appends, once, on the test clock', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const dirs = yield* scratch
      const file = yield* writeSlot(dirs.home, { lines: ['level=info boot', 'level=info ready'] })
      // The command's own output, one Ref per stream: what a pipe reads must be the rows alone, nothing else.
      const rows = yield* Ref.make<string>('')
      const diagnostics = yield* Ref.make<string>('')
      // Each row the command prints is a signal: a step waits on the rows themselves, never on a count of scheduler turns.
      const printedRow = yield* Queue.unbounded<void>()
      const output: OutputShape = {
        write: text => Ref.update(rows, current => `${current}${text}`).pipe(Effect.andThen(Queue.offer(printedRow, undefined))),
        line: text => Ref.update(rows, current => `${current}${text ?? ''}\n`).pipe(Effect.andThen(Queue.offer(printedRow, undefined))),
        status: text => Ref.update(diagnostics, current => `${current}${text ?? ''}\n`),
        diagnostic: text => Ref.update(diagnostics, current => `${current}${text}\n`),
      }
      const printed = () => Ref.get(rows)
      // Waits until the rows hold what the step expects; the file reads are real I/O, so how many turns that takes is not fixed.
      const settle = (done: (text: string) => boolean): Effect.Effect<void> =>
        Effect.gen(function* () {
          while (!done(yield* printed())) yield* Queue.take(printedRow)
        })
      const fiber = yield* Effect.forkScoped(
        logsCommand
          .logs({ process: undefined, lines: 200, follow: true, intervalMs: 1000, target: { _tag: 'Local' } })
          .pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(Output, output),
                ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: dirs.home, NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project } })),
              ),
            ),
          ),
      )
      // The daemon's clock: the poll interval elapses on the test clock, as often as the follow loop sleeps on it.
      yield* Effect.forkScoped(Effect.forever(TestClock.adjust(1000).pipe(Effect.andThen(Effect.yieldNow))))
      yield* settle(text => text.includes('level=info ready'))
      const before = yield* printed()
      assert.strictEqual(before.split('level=info ready').length - 1, 1, 'the tail that already existed prints once')
      assert.strictEqual(before, 'level=info boot\nlevel=info ready\n', 'the tail is the file’s own bytes, line for line')
      // The daemon appends a complete line (a logfmt write ends in a newline): a poll prints exactly that line.
      yield* fs.writeFileString(file, 'level=info boot\nlevel=info ready\nlevel=error late failure\n')
      yield* settle(text => text.includes('late failure'))
      // A later append proves later polls ran: had one reprinted the followed line, it would show before this one.
      yield* fs.writeFileString(file, 'level=info boot\nlevel=info ready\nlevel=error late failure\nlevel=info later\n')
      yield* settle(text => text.includes('level=info later'))
      const after = yield* printed()
      assert.strictEqual(after.split('level=error late failure').length - 1, 1, 'a followed line prints once, never twice')
      // Piped, the rows are stable: no padding, no colour, no repeat of the header between polls.
      assert.strictEqual(after, 'level=info boot\nlevel=info ready\nlevel=error late failure\nlevel=info later\n')
      assert.notInclude(after, '\u001b', 'a pipe gets no terminal control codes')
      const head = yield* Ref.get(diagnostics)
      assert.strictEqual(head.split('source-abc pid 4242').length - 1, 1, 'the counts are a header, printed once, on stderr')
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a remote target without a process name says why it cannot read another machine’s server log', () =>
    Effect.gen(function* () {
      const buffered = yield* bufferedOutput
      const error = yield* Effect.flip(
        logsCommand.logs({ process: undefined, follow: false, target: { _tag: 'Remote', url: 'http://127.0.0.1:1' } }).pipe(Effect.provide(buffered.layer)),
      )
      assert.strictEqual(error._tag, 'CliFailure')
      if (error._tag !== 'CliFailure') return
      assert.include(error.hint, 'mao logs <name> --remote')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
