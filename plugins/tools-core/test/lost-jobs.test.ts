import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { HostLifetime } from '@notrecode/runtime-contracts/services'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, Exit, FileSystem, Layer, Option, Path, Queue, Schedule, Schema, Scope } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { WrittenCommand } from '../src/written-command.ts'
import { shellKill, shellOutput, shellRun } from '../src/contracts.ts'
import { commandName, shortCommand } from '../src/lost-jobs.ts'
import { agentIn, alice, workspace } from './harness.ts'

/** The two operations of other plugins the shell reaches by id: the thread's queue and the run recovery of a boot. */
const queueAdd = defineOperation({
  id: 'agent.queue.add',
  kind: 'mutation',
  input: Schema.Struct({ threadId: Schema.String, text: Schema.String, clientId: Schema.String }),
  output: Schema.Struct({}),
  error: Schema.Struct({ _tag: Schema.Literal('QueueClosed') }),
})
const recover = defineOperation({ id: 'runs.recover', kind: 'mutation', input: Schema.Struct({}), output: Schema.Struct({}) })

interface Told {
  readonly thread: string
  readonly text: string
  readonly by: Invocation['participant']
}

/** Each case starts real shells, which take seconds on a loaded machine. */
const spawning = 20_000

const long = '/bin/sleep 60'

/** One home that servers come and go on: a database, a workspace, and what its threads were told. */
const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'lost-jobs-' })
  const database = yield* Layer.build(SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'home.db') }))
  const sql = Context.get(database, SqlClient.SqlClient)
  const told = yield* Queue.unbounded<Told>()
  const closed = { queue: false }
  const others = definePlugin({
    id: 'others',
    version: '1.0.0',
    operations: [queueAdd, recover],
    setup: Effect.succeed([
      contribute(queueAdd).impl({
        name: 'record',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            if (closed.queue) return yield* Effect.fail({ _tag: 'QueueClosed' as const })
            yield* Queue.offer(told, { thread: input.threadId, text: input.text, by: (yield* CurrentInvocation).participant })

            return {}
          }),
      }),
      contribute(recover).impl({ name: 'none', strength: 'default', run: () => Effect.succeed({}) }),
    ]),
  })
  const real = yield* Host

  /** A server on this home. `pid` is the process it says it is; `stop` closes it the way a normal stop does. */
  const server = Effect.fnUntraced(function* (options: { readonly pid?: number; readonly takesRuns?: boolean } = {}) {
    const scope = yield* Scope.fork(yield* Effect.scope)
    const { kernel } = yield* workspace({ root, plugins: [others] }).pipe(
      Effect.provideService(HostLifetime, { takesRuns: options.takesRuns ?? true }),
      Effect.provideService(Host, { ...real, pid: options.pid ?? real.pid }),
      Effect.provide(database),
      Scope.provide(scope),
    )
    const start = (command: string, by: Invocation = agentIn('t1')) =>
      kernel.invoke(shellRun, { command, background: true }).pipe(
        withInvocation({ ...by, scope: { ...by.scope, project: root } }),
        Effect.map(result => (result._tag === 'Completed' ? '' : result.jobId)),
      )

    return { kernel, start, recover: kernel.invoke(recover, {}), stop: Scope.close(scope, Exit.void) }
  })

  /** The commands still written down. */
  const rows = sql<{ readonly command: string; readonly pid: number }>`SELECT command, pid FROM background_jobs ORDER BY started_at`

  return { server, told, closed, sql, rows }
})

/** The pid of a real process that has exited, which is what a killed server's pid is. */
const deadPid = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(ChildProcess.make('/bin/sh', ['-c', 'exit 0']))
    yield* child.exitCode

    return Number(child.pid)
  }),
)

const nothingMore = (told: Queue.Queue<Told>) => Queue.take(told).pipe(Effect.timeoutOption('300 millis'), Effect.map(Option.isNone))

describe('a background command the server took along when it stopped', () => {
  it.live(
    'is told once to the thread that started it, with its name and what to do next',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const first = yield* home.server()
        const job = yield* first.start(long)
        yield* first.stop

        const second = yield* home.server()
        yield* second.recover
        const message = yield* Queue.take(home.told)
        assert.strictEqual(message.thread, 't1')
        assert.deepInclude(message.by, { id: 'tools-core', kind: 'automation' })
        assert.include(message.text, `${job}: sleep\n`)
        assert.include(message.text, 'It was stopped together with the server.')
        assert.include(message.text, 'It was not started again. Its full command is in the shell.run call of this thread. Check what it left behind first')
        yield* second.recover
        assert.isTrue(yield* nothingMore(home.told), 'a second pass says nothing')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawning,
  )

  it.live(
    'says after a kill that the command may still run and how to stop it, one message for all of a thread',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        // The killed server never closes, so its commands go on, as they do after `kill -9`.
        const killed = yield* home.server({ pid: yield* deadPid })
        const one = yield* killed.start(`${long}; echo one`)
        const two = yield* killed.start(`${long}; echo two`)
        const other = yield* killed.start(`${long}; echo other`, agentIn('t2'))
        const pids = (yield* home.rows).map(row => row.pid)

        const next = yield* home.server()
        yield* next.recover
        const messages = [yield* Queue.take(home.told), yield* Queue.take(home.told)]
        assert.isTrue(yield* nothingMore(home.told))
        const mine = messages.find(message => message.thread === 't1')?.text ?? ''
        assert.include(mine, '2 background commands of this thread')
        assert.include(mine, `${one}: sleep`)
        assert.include(mine, `${two}: sleep`)
        assert.notInclude(mine, other)
        assert.include(mine, `may still be running without the server, as process group ${pids[0]}`)
        assert.include(mine, `kill -- -${pids[1]}`)
        assert.include(messages.find(message => message.thread === 't2')?.text ?? '', `${other}: sleep`)
      }).pipe(Effect.provide(NodeServices.layer)),
    spawning,
  )

  it.live(
    'says that a command which no longer runs is gone, without claiming how it ended',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const first = yield* home.server({ pid: yield* deadPid })
        yield* first.start(long)
        yield* first.stop
        // What a killed server leaves: nobody was there to write that it stopped the command.
        yield* home.sql`UPDATE background_jobs SET stopped = 0`

        yield* (yield* home.server()).recover
        assert.include((yield* Queue.take(home.told)).text, 'It no longer runs, and how it ended is not known.')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawning,
  )

  it.live(
    'is said again on the next start when the thread could not be told',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const first = yield* home.server()
        yield* first.start(long)
        yield* first.stop
        home.closed.queue = true
        const second = yield* home.server()
        yield* second.recover
        assert.isTrue(yield* nothingMore(home.told))
        home.closed.queue = false
        yield* second.recover
        assert.include((yield* Queue.take(home.told)).text, ': sleep')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawning,
  )

  it.live(
    'is not told for a command that still runs, one its agent knows the end of, one a person started, or one of a one-shot command',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const oneShot = yield* home.server({ takesRuns: false })
        yield* oneShot.start(long)
        yield* oneShot.stop

        const serving = yield* home.server()
        const running = yield* serving.start(long)
        const killed = yield* serving.start(long)
        yield* serving.kernel.invoke(shellKill, { jobId: killed }).pipe(withInvocation(agentIn('t1')))
        const read = yield* serving.start('echo done')
        yield* serving.kernel.invoke(shellOutput, { jobId: read, wait: true }).pipe(withInvocation(agentIn('t1')))
        yield* serving.start(long, alice)
        yield* serving.recover
        assert.isTrue(yield* nothingMore(home.told), 'the server that runs the command is still here')
        // The rows of the ended ones go in the background; a row that stays runs into the test's deadline.
        yield* home.rows.pipe(Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: rows => rows.length === 1 }))

        yield* serving.stop
        yield* (yield* home.server()).recover
        const { text } = yield* Queue.take(home.told)
        assert.include(text, `${running}: sleep`)
        assert.include(text, 'a background command of this thread')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawning,
  )

  it.live(
    'neither the record nor the message holds an argument or a variable of the command',
    () =>
      Effect.gen(function* () {
        const home = yield* installation
        const first = yield* home.server()
        yield* first.start("TOKEN='hush one' /bin/sh -c 'exec /bin/sleep 60' hush-two; echo hush-three")
        const kept = JSON.stringify(yield* home.sql`SELECT * FROM background_jobs`)
        yield* first.stop
        yield* (yield* home.server()).recover
        const { text } = yield* Queue.take(home.told)
        assert.include(text, ': sh\n')
        assert.notInclude(kept, 'hush')
        assert.notInclude(text, 'hush')
      }).pipe(Effect.provide(NodeServices.layer)),
    spawning,
  )

  it.each([
    ['pnpm test --token abc', 'pnpm'],
    ["cd '/srv/a; b' && export KEY='a b'; ./node_modules/.bin/vitest run", 'vitest'],
    ['A=1 B="two words" sudo env C=3 docker compose up', 'docker'],
    ['/bin/sleep 60', 'sleep'],
    ['cd /srv', 'cd'],
    [WrittenCommand.withContext([['NOTRE_THREAD_ID', 't1']], 'make all'), 'make'],
    // Not readable as a plain name: said as such, never guessed from a piece that may be a secret.
    ['TOKEN=$(cat my secret) deploy', 'a shell command'],
    ['TOKEN=`cat my secret` deploy', 'a shell command'],
    ['cd "$(cat my secret)" && deploy', 'cd'],
    ['"my secret" x', 'a shell command'],
    ['sudo -u secret deploy', 'a shell command'],
    ['$SECRET run', 'a shell command'],
    ['for x in secret; do deploy; done', 'a shell command'],
    ['', 'a shell command'],
  ])('%s is named %s', (command, name) => {
    assert.strictEqual(commandName(command), name)
  })

  it('a message names the command its agent wrote, not the variables every command gets in front', () => {
    const written = "export NODE_ENV='test'; pnpm test"
    const prefix = WrittenCommand.withContext(
      [
        ['NOTRE_THREAD_ID', 't1'],
        ['NOTRE_RUN_ID', undefined],
        ['NOTRE_PROJECT', `/srv/it's here/${'deep/'.repeat(60)}`],
      ],
      '',
    )
    assert.strictEqual(shortCommand(`${prefix}${written}`), written)
  })
})
