import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { healthReport, type HealthReportInput } from '@notrecode/health/contracts'
import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, FileSystem, Logger, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'
import type { KeeperSpec } from '../src/keeper/wire.ts'

/**
 * A native keeper beside the built-in one (`agent-runtimes.keeperProgram`), with real processes. The program itself is
 * built apart and is on no test machine by default, so a script stands for it here: what these cases hold is that a
 * turn never fails because of it.
 */

/** The health list's place: what a keeper's start reports. */
const reportsInto = (reports: Array<HealthReportInput>) =>
  definePlugin({
    id: 'test-health',
    version: '1.0.0',
    operations: [healthReport],
    setup: Effect.succeed([
      contribute(healthReport).impl({
        name: 'capture',
        run: input =>
          Effect.sync(() => {
            reports.push(input)

            return {
              entry: {
                key: `${input.source}|${input.problem}`,
                source: input.source,
                problem: input.problem,
                hint: input.hint,
                state: input.status === 'recovered' ? ('recovered' as const) : ('failing' as const),
                count: 1,
                firstAt: 0,
                lastAt: 0,
                lastError: input.error ?? null,
                notifiedAt: null,
              },
              notified: false,
            }
          }),
      }),
    ]),
  })

/** What the sessions of one test share: their home and the program's path, and the warnings and reports they collect. */
interface Shared {
  readonly home: string
  readonly program: string
  readonly warnings: Array<string>
  readonly reports: Array<HealthReportInput>
}

/**
 * Starts a keeper with `script` as the native one (null: a path where nothing is), and reads the answer of a small CLI under it.
 * With `shared`, the session starts in the same home with the same program, and its warnings and reports go to the same lists.
 */
const turnUnder = (
  script: ((paths: { readonly started: string }) => string) | null,
  needs: Partial<Pick<KeeperSpec, 'leftover' | 'session'>> = {},
  options: { readonly runId?: string; readonly shared?: Shared } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const runId = options.runId ?? 'run-native'
    const home = options.shared?.home ?? (yield* fs.makeTempDirectoryScoped({ prefix: 'keeper-native-' }))
    const program = options.shared?.program ?? path.join(home, 'notre-keeper')
    const started = path.join(home, 'started')
    const pictures = path.join(home, `pictures-${runId}`)
    yield* fs.makeDirectory(pictures)
    if (script !== null) {
      // Appends: every start of the program leaves its own line, so a test can count the starts.
      yield* fs.writeFileString(program, `#!/bin/sh\necho "$$ $*" >> '${started}'\n${script({ started })}\n`)
      yield* fs.chmod(program, 0o755)
    }
    const warnings = options.shared?.warnings ?? []
    const logger = Logger.make<unknown, void>(entry => {
      if (entry.logLevel === 'Warn') warnings.push(String(entry.message))
    })
    const reports = options.shared?.reports ?? []
    const kernel = yield* makeKernel([reportsInto(reports)])
    const record = yield* KeeperClient.start(spawner, {
      home,
      program,
      runId,
      binary: '/bin/sh',
      args: ['-c', `ls -d '${pictures}'`],
      cwd: home,
      env: { PATH: '/usr/bin:/bin', TOKEN: 'not-for-logs' },
      owner: { home, pid: host.pid },
      attachTimeoutMs: 30_000,
      listenTimeoutMs: 30_000,
      cleanup: [pictures],
      account: null,
      session: null,
      ...needs,
    }).pipe(Effect.provide(Logger.layer([logger])), Effect.provideService(Kernel, kernel))
    yield* Effect.addFinalizer(() => host.signal({ pid: record.pid, signal: 'SIGKILL' }).pipe(Effect.ignore))
    const lines: Array<string> = []
    yield* KeeperClient.attach({
      record,
      authorize: Effect.void,
      launch: { input: null, end: true },
      onAttached: () => Effect.void,
      onLine: line => Effect.sync(() => lines.push(line.text)),
    }).pipe(Effect.scoped)
    const runs = (yield* fs.readFileString(started).pipe(Effect.orElseSucceed(() => '')))
      .trim()
      .split('\n')
      .filter(line => line !== '')
    const [pid = '', ...args] = (runs.at(-1) ?? '').split(' ')

    return {
      home,
      program,
      pictures,
      lines,
      warnings,
      reports,
      record,
      starts: runs.length,
      native: { pid: Number(pid), args: args.join(' ') },
    }
  })

const keeper = `${import.meta.dirname}/../src/keeper/keeper-main.ts`

describe('a native keeper', () => {
  it.live(
    'holds the turn, and is named after its run and home',
    () =>
      Effect.gen(function* () {
        const host = yield* Host
        const turn = yield* turnUnder(() => `exec '${host.execPath}' '${keeper}'`)
        assert.strictEqual(turn.record.pid, turn.native.pid)
        assert.strictEqual(turn.native.args, `run-native for ${turn.home}`)
        assert.deepStrictEqual(turn.lines, [turn.pictures])
        assert.deepStrictEqual(turn.warnings, [])
        assert.deepStrictEqual(
          turn.reports.map(each => each.status),
          ['recovered'],
          'an earlier failure is answered',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The keeper behind the script starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  it.live(
    'is not asked to hold a turn that needs what only the built-in one does',
    () =>
      Effect.gen(function* () {
        const turn = yield* turnUnder(() => 'exit 64', { leftover: { notice: 'waiting for a command', waitMs: 0 } })
        assert.strictEqual(turn.native.args, '', 'the native one never started')
        assert.deepStrictEqual(turn.lines, [turn.pictures])
        assert.deepStrictEqual(turn.warnings, [])
        assert.deepStrictEqual(turn.reports, [], 'not a failure, so nobody is told')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The built-in keeper starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  it.live(
    'is not asked to hold the session of a thread that only reads: its record could not say so',
    () =>
      Effect.gen(function* () {
        const session = { idleMs: 60_000, backgroundPinMs: 60_000, unansweredMs: 60_000, onlyReads: true }
        const turn = yield* turnUnder(() => 'exit 64', { session })
        assert.strictEqual(turn.native.args, '', 'the native one never started')
        assert.strictEqual(turn.record.onlyReads, true)
        assert.deepStrictEqual(turn.warnings, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // The built-in keeper starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  it.live(
    'that refuses this server is started once for two sessions, and both run under the built-in keeper',
    () =>
      Effect.gen(function* () {
        const first = yield* turnUnder(() => 'exit 64')
        const shared = { home: first.home, program: first.program, warnings: first.warnings, reports: first.reports }
        const second = yield* turnUnder(() => 'exit 64', {}, { runId: 'run-native-2', shared })
        assert.strictEqual(second.starts, 1, 'the program was started by the first session only')
        assert.deepStrictEqual(first.lines, [first.pictures], 'the first CLI ran under the built-in keeper')
        assert.deepStrictEqual(second.lines, [second.pictures], 'the second CLI ran under the built-in keeper')
        assert.lengthOf(second.warnings, 1, 'one warning for both sessions')
        assert.lengthOf(second.reports, 1, 'one report for both sessions')
        assert.include(second.reports[0]?.error, 'different builds')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two built-in keepers start as node processes from source: seconds each on a loaded machine.
    60_000,
  )

  it.live(
    'that exits with another code is tried for each session, and each session says so',
    () =>
      Effect.gen(function* () {
        const first = yield* turnUnder(() => 'exit 70')
        const shared = { home: first.home, program: first.program, warnings: first.warnings, reports: first.reports }
        const second = yield* turnUnder(() => 'exit 70', {}, { runId: 'run-native-2', shared })
        assert.strictEqual(second.starts, 2, 'the program was tried for both sessions')
        assert.deepStrictEqual(first.lines, [first.pictures])
        assert.deepStrictEqual(second.lines, [second.pictures])
        assert.lengthOf(second.warnings, 2, 'a warning for each session')
        assert.lengthOf(second.reports, 2, 'a report for each session')
        assert.include(second.reports[1]?.error, 'exited with code 70')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two built-in keepers start as node processes from source: seconds each on a loaded machine.
    60_000,
  )

  for (const fault of [
    { name: 'is not there', script: null, warning: 'could not be started', reason: 'could not be started' },
    {
      name: 'refuses what this server sends',
      script: () => 'exit 64',
      warning: 'does not speak the version this server does',
      reason: 'different builds',
    },
    { name: 'never listens', script: () => 'exec sleep 600', warning: 'did not start listening within 5s', reason: 'did not start listening within 5s' },
  ])
    it.live(
      `that ${fault.name} leaves the turn to the built-in one, with its folders, and says so`,
      () =>
        Effect.gen(function* () {
          const host = yield* Host
          const turn = yield* turnUnder(fault.script)
          assert.notStrictEqual(turn.record.pid, turn.native.pid)
          assert.deepStrictEqual(turn.lines, [turn.pictures], 'the CLI ran once, with the folders its turn made for it')
          assert.lengthOf(turn.warnings, 1)
          assert.include(turn.warnings[0], turn.program)
          assert.include(turn.warnings[0], fault.warning)
          assert.include(turn.warnings[0], 'notre config unset agent-runtimes.keeperProgram')
          assert.notInclude(turn.warnings[0], 'different builds', 'the log names the next step, the report keeps the reason')
          assert.notInclude(turn.warnings[0], 'not-for-logs')
          assert.lengthOf(turn.reports, 1, 'the person is told, not only the log')
          assert.notStrictEqual(turn.reports[0]?.status, 'recovered')
          assert.isDefined(turn.reports[0]?.notifyEveryMillis, 'a notification at the first one')
          assert.include(turn.reports[0]?.error, fault.reason)
          assert.include(turn.reports[0]?.hint, 'notre config unset agent-runtimes.keeperProgram')
          if (fault.script !== null) assert.isFalse(yield* host.isAlive(turn.native.pid), 'nothing of the native one is left')
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      // The native one gets 5 s to listen, then the built-in one starts as a node process from source.
      50_000,
    )
})
