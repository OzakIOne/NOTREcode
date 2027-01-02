import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host, ParsedCommand } from '@notrecode/host'
import { Duration, Effect, Logger, Option } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { makeToolGroups, ToolProcesses } from '../src/keeper/tool-groups.ts'

/** What `ps -A -o pid=,ppid=,pgid=,lstart=` prints: a CLI (100) with a helper in its group, a tool, and a stranger. */
const listing = `
  100    50   100 Tue Dec 22 10:00:00 2026
  101   100   100 Tue Dec 22 10:00:01 2026
  200   100   200 Tue Dec 22 10:00:05 2026
  201   200   200 Tue Dec 22 10:00:06 2026
  202     1   200 Tue Dec 22 10:00:07 2026
  300     1   300 Tue Dec 22 09:00:00 2026
`

describe('the process groups of a CLI’s tools', () => {
  it('are the groups below the CLI, whole, without its own and without a stranger', () => {
    const tools = ToolProcesses.of(ToolProcesses.parse(listing), 100)
    assert.deepStrictEqual(
      tools.map(row => row.pid),
      [200, 201, 202],
    )
  })

  it('are still there while one noted process runs, also with its start read a second later', () => {
    const noted = ToolProcesses.of(ToolProcesses.parse(listing), 100)
    assert.deepStrictEqual(ToolProcesses.groupsLeft(noted, ToolProcesses.parse('201 1 200 Tue Dec 22 10:00:07 2026')), [200])
  })

  it('are gone once their pids belong to other processes', () => {
    const noted = ToolProcesses.of(ToolProcesses.parse(listing), 100)
    assert.deepStrictEqual(ToolProcesses.groupsLeft(noted, ToolProcesses.parse('200 1 200 Tue Dec 22 12:00:00 2026')), [])
  })
})

/** Runs `effect` with a logger that collects what it says instead of printing it. */
const loggedWhile = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const said: Array<{ readonly level: string; readonly message: string }> = []
    const logger = Logger.make<unknown, void>(options => {
      said.push({
        level: options.logLevel,
        message: (Array.isArray(options.message) ? options.message : [options.message]).map(each => String(each)).join(' '),
      })
    })

    return { said, answered: yield* effect.pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false }))) }
  })

/**
 * A `ps` that refuses: a real `sh` says what one in a sandbox does and exits 1, so the code reads the exit code and the
 * error a real program gives (AGENTS.md, Toolchain 6).
 */
const psRefusing = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service']) =>
  ChildProcessSpawner.make(() =>
    spawner.spawn(
      ParsedCommand.make('sh', ['-c', 'printf %s\\n "ps: sysctl(kern.proc) failed: operation not permitted" >&2; exit 1'], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    ),
  )

/** The machine as the keeper sees it here: no group of any CLI is alive, so nothing is signalled. */
const nothingAlive = (host: Effect.Success<typeof Host>) => ({ ...host, isGroupAlive: () => Effect.succeed(false) })

describe('what a keeper answers about the commands of an ended CLI', () => {
  it.live('says `ps` could not run, in one line, and the end of the CLI carries why its tools were left running', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const host = yield* Host
      const cli = 100
      const { said, answered: refusal } = yield* loggedWhile(
        Effect.gen(function* () {
          const tools = yield* makeToolGroups
          // The look before a kill: the keeper's only chance to note the groups the CLI's tools run in.
          yield* tools.lookBeforeKill(cli)

          return yield* tools.end({ cli, grace: Duration.millis(1) })
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, psRefusing(spawner)), Effect.provideService(Host, nothingAlive(host))),
      )

      // One line, whichever look or end noticed it first.
      assert.deepStrictEqual(
        said.map(line => line.level),
        ['Warn'],
      )
      assert.include(said.map(line => line.message).join(), 'ps could not run, so the tools of the ended CLI were not stopped')
      const why = Option.isSome(refusal) ? refusal.value.message : 'nothing, so its tools read as none'
      assert.include(why, 'ps could not run, so the tools of the ended CLI were not stopped')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('reads the `ps` this machine runs when it answers', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const host = yield* Host
      const { said, answered: refusal } = yield* loggedWhile(
        Effect.gen(function* () {
          const tools = yield* makeToolGroups
          // This very process is the CLI: `ps` lists its group, so the look happened.
          yield* tools.lookBeforeKill(process.pid)

          return yield* tools.end({ cli: process.pid, grace: Duration.millis(1) })
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner), Effect.provideService(Host, nothingAlive(host))),
      )

      assert.deepStrictEqual(said, [])
      assert.deepStrictEqual(refusal, Option.none())
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
