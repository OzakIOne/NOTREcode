import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { sessionSpentKind } from '@notrecode/agent-runtime-contracts/ids'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList, runsRecover, RunStates } from '@notrecode/runs/contracts'
import type { Runtime } from '@notrecode/runtime'
import { usageRecord } from '@notrecode/runtime-contracts/usage'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { usageCheck } from '@notrecode/usage/contracts'
import { Clock, Effect, FileSystem, Option, Path, Schedule, type Scope, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'
import { decodeClientFrame, encodeKeeperEnd, encodeKeeperFrame, encodeKeeperRecord, encodeSpoolEntry, type KeeperEnd, socketLines } from '../src/keeper/wire.ts'
import { WarmSpool } from '../src/warm-unposted.ts'
import { messagesOf, scratch, type Scratch, session, type SessionOptions, textOf } from './harness.ts'

/**
 * A session's helper gets a new process with each CLI, under the same name. A wake an earlier one left names tasks the
 * present one never ran: followed there, it held an idle helper and its CLI for four hours (2026-12-25, five of ten).
 */

const keeperId = 'session-0123456789abcdef'
/** A pid no process of this machine has: macOS stops at 99,998 and Linux at 4,194,304. */
const ended = 9_999_999

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 30_000)

const eventually = <A, E, R>(look: Effect.Effect<A, E, R>, until: (value: A) => boolean) =>
  look.pipe(Effect.repeat({ schedule: Schedule.spaced('25 millis'), until }), Effect.timeout('10 seconds'))

/** The session's present helper: it answers whoever attaches with the lines it printed, and says who holds it open. */
const present = Effect.fn(function* (dirs: Scratch, printed: ReadonlyArray<string> = []) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(dirs.home, 'agent-runtimes', 'keepers')
  yield* fs.makeDirectory(directory, { recursive: true })
  const seen = { attached: 0, using: 0 }
  const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
  yield* Effect.forkScoped(
    server.run(socket =>
      Effect.gen(function* () {
        const conn = yield* socketLines(socket)
        yield* conn.lines.pipe(
          Stream.runForEach(line =>
            Effect.gen(function* () {
              const frame = Option.getOrUndefined(decodeClientFrame(line))
              if (frame?._tag !== 'Hello') return
              seen.attached += 1
              // As the helper counts (`keeper-main.ts`): a reader that lets the session end is no user of it.
              if (frame.reap !== true) {
                seen.using += 1
                yield* Effect.addFinalizer(() => Effect.sync(() => (seen.using -= 1)))
              }
              yield* conn.write(encodeKeeperFrame({ _tag: 'Welcome', acked: 0, childPid: process.pid, printed: printed.length }))
              const after = frame.after ?? printed.length
              for (const [index, text] of printed.entries()) if (index + 1 > after) yield* conn.write(encodeKeeperFrame({ _tag: 'Line', seq: index + 1, text }))
            }),
          ),
        )
      }).pipe(Effect.scoped, Effect.ignore),
    ),
  )
  const port = server.address._tag === 'UnixPathAddress' ? 0 : server.address.port
  yield* fs.writeFileString(
    path.join(directory, `${keeperId}.json`),
    encodeKeeperRecord({
      runId: keeperId,
      pid: process.pid,
      port,
      token: 'token',
      childPid: process.pid,
      owner: { home: dirs.home, pid: process.pid },
      account: null,
      background: { tasks: 0, polls: 0 },
    }),
  )
  yield* fs.writeFileString(
    path.join(directory, `${keeperId}.spool.jsonl`),
    [encodeSpoolEntry({ _tag: 'Opened', token: 'token' }), ...printed.map((text, index) => encodeSpoolEntry({ _tag: 'Line', seq: index + 1, text }))]
      .map(line => `${line}\n`)
      .join(''),
  )

  return seen
})

/** Writes down the wake a turn left for `cli`, as a server that ended since did. */
const leaveWake = Effect.fn(function* (
  dirs: Scratch,
  wake: {
    readonly threadId: string
    readonly cli: number
    readonly after: number
    /** Its CLI as the run that shows the wait is named by; an earlier build wrote none. */
    readonly runCli?: number
    readonly groups?: ReadonlyArray<number>
    readonly task?: string
    readonly output?: string
  },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { threadId, task, output, ...place } = wake
  const taskId = task ?? 'task-1'
  const turn = { threadId, agent: 'claude-code', user: { id: 'user:local', kind: 'human' }, after: 0, through: 0, sessionId: 'cli-session' }
  yield* fs.writeFileString(
    path.join(dirs.home, 'agent-runtimes', 'keepers', WarmSpool.wakeFileOf({ keeperId, ...place })),
    JSON.stringify({
      turn,
      keeperId,
      ...place,
      taskIds: [taskId],
      names: [task ?? 'Run the slow tests'],
      armedPid: ended,
      ...(output === undefined ? {} : { outputs: { [taskId]: output } }),
    }),
  )
})

/** Writes down how the session's helpers ended, oldest first. */
const leaveEnds = Effect.fn(function* (dirs: Scratch, ends: ReadonlyArray<Pick<KeeperEnd, 'keeper' | 'cause'>>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.writeFileString(
    KeeperClient.endLogOf({ path, home: dirs.home, runId: keeperId }),
    ends.map((end, index) => `${encodeKeeperEnd({ runId: keeperId, at: index + 1, ...end })}\n`).join(''),
  )
})

const wakesOf = Effect.fn(function* (dirs: Scratch, cli: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = yield* fs.readDirectory(path.join(dirs.home, 'agent-runtimes', 'keepers'))

  return names.filter(name => name.startsWith(`${keeperId}.${String(cli)}.`) && name.endsWith('.wake.json'))
})

const optionsOf = (dirs: Scratch, runtimeOptions: { readonly claudeBackgroundPinMs?: number; readonly claudeSessions?: boolean } = {}) => ({
  ...dirs,
  mode: 'claude' as const,
  keepers: true,
  runtimeOptions: { claudeSessions: true, claudeWakeCheckMs: 50, ...runtimeOptions },
})

/** One server lifetime, with what the test starts in it (the present helper, a command) gone when the test is over. */
const during = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Runtime | NodeServices.NodeServices | Scope.Scope>) =>
  session(options, Effect.scoped(use))

const newThread = Effect.gen(function* () {
  const kernel = yield* Kernel

  return (yield* kernel.invoke(threadsCreate, { title: 'a wake of an earlier helper' })).id
})

const recover = Effect.gen(function* () {
  const kernel = yield* Kernel
  yield* kernel.invoke(runsRecover, {})
})

/** The background work the thread still shows as running. */
const working = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel.invoke(runsList, { threadId, limit: 50 })

    return runs.filter(run => run.kind.endsWith('.background') && !RunStates.isTerminal(run.state)).length
  })

/** Every wait for background work the thread ever showed, by the run that shows it. */
const waitsOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel.invoke(runsList, { threadId, kind: 'agent.external.claude-code.background', limit: 50 })

    return Object.fromEntries(runs.map(run => [run.runId, run.state]))
  })

/** The thread's turns of the agent, oldest first: what each read and how it went. */
const turnsOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel

    return (yield* kernel.invoke(runsList, { threadId, kind: 'agent.external.claude-code', limit: 50 })).map(run => run.state)
  })

/** A thread the agent worked in: one turn, over, in a CLI of its own that ends with it. */
const workedThread = Effect.gen(function* () {
  const kernel = yield* Kernel
  const threadId = yield* newThread
  yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'start the slow tests' }] })
  yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
  assert.deepStrictEqual(yield* turnsOf(threadId), ['completed'])

  return threadId
})

/** The messages the runtime itself posted for the agent. */
const postedByRuntime = (threadId: string) => Effect.map(messagesOf(threadId), messages => messages.filter(message => message.author.id === 'agent-runtimes'))

/** How often the thread was told what became of the job. */
const toldOf = (threadId: string) => Effect.map(messagesOf(threadId), messages => textOf(messages).split('The background job "Run the slow tests"').length - 1)

/** Waits until the wake is closed: its file gone, its background run ended. */
const closed = Effect.fn(function* (dirs: Scratch, threadId: string) {
  yield* eventually(wakesOf(dirs, ended), files => files.length === 0)
  yield* eventually(working(threadId), count => count === 0)
})

/** A command of an earlier helper that outlived it, in a process group of its own. */
const outliving = ChildProcess.make('sleep', ['60'], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })

describe('a wake an earlier helper of the session left', () => {
  live('does not keep the present helper in use, which keeps its reader', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const threadId = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveWake(dirs, { threadId, cli: ended, after: 3 })
          yield* recover
          yield* eventually(
            Effect.sync(() => helper.attached),
            attached => attached > 0,
          )
          assert.strictEqual(helper.using, 0, 'a helper with nothing to do may end')
        }),
      )
    }),
  )

  live('is closed and told once when its job is gone, however many turns left one', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const threadId = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveWake(dirs, { threadId, cli: ended, after: 3, groups: [ended] })
          yield* leaveWake(dirs, { threadId, cli: ended, after: 5, groups: [ended] })
          yield* recover
          yield* closed(dirs, threadId)
          assert.strictEqual(yield* toldOf(threadId), 1)
          assert.include(textOf(yield* messagesOf(threadId)), 'no report was received')
          assert.strictEqual(helper.using, 0)
        }),
      )
    }),
  )

  live('is closed without a word or a turn when that helper left with every job reported', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* during(
        optionsOf(dirs, { claudeSessions: false }),
        Effect.gen(function* () {
          const threadId = yield* workedThread
          const before = (yield* messagesOf(threadId)).length
          yield* present(dirs)
          yield* leaveEnds(dirs, [{ keeper: ended, cause: 'idle' }])
          yield* leaveWake(dirs, { threadId, cli: ended, after: 3 })
          yield* recover
          yield* closed(dirs, threadId)
          assert.lengthOf(yield* messagesOf(threadId), before)
          assert.deepStrictEqual(yield* turnsOf(threadId), ['completed'])
        }),
      )
    }),
  )

  live('is told with the others of its session in one message, which one turn reads', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const threadId = yield* during(
        optionsOf(dirs, { claudeSessions: false }),
        Effect.gen(function* () {
          const thread = yield* workedThread
          yield* present(dirs)
          for (const [index, task] of ['unit tests', 'lint', 'build'].entries())
            yield* leaveWake(dirs, { threadId: thread, cli: ended, after: 3 + index, groups: [ended], task })
          yield* recover
          yield* closed(dirs, thread)
          yield* eventually(turnsOf(thread), states => states.length > 1 && states.every(RunStates.isTerminal))

          return thread
        }),
      )
      yield* during(
        optionsOf(dirs, { claudeSessions: false }),
        Effect.gen(function* () {
          // The same jobs once more, from a turn whose wake the server before did not see.
          yield* leaveWake(dirs, { threadId, cli: ended, after: 9, groups: [ended], task: 'lint' })
          yield* recover
          yield* closed(dirs, threadId)
          const [message, ...more] = yield* postedByRuntime(threadId)
          assert.isDefined(message)
          assert.lengthOf(more, 0, 'one message for all of them')
          const text = textOf(message === undefined ? [] : [message])
          for (const task of ['unit tests', 'lint', 'build']) assert.include(text, `"${task}"`)
          assert.include(text, '3 background jobs')
          assert.include(text, 'no report was received')
          assert.deepStrictEqual(yield* turnsOf(threadId), ['completed', 'completed'], 'one turn reads it')
          const last = (yield* messagesOf(threadId)).at(-1)
          assert.strictEqual(last?.author.id, 'agent:claude-code', 'the agent answered after it')
        }),
      )
    }),
  )

  live('names the file with the output of its job, whichever turn knew it, and none that is gone', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const output = path.join(dirs.home, 'task-1.output')
      const gone = path.join(dirs.home, 'lint.output')
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const [one, two] = [yield* newThread, yield* newThread]
          yield* present(dirs)
          yield* fs.writeFileString(output, '12 passed')
          yield* leaveWake(dirs, { threadId: one, cli: ended, after: 3, groups: [ended] })
          yield* leaveWake(dirs, { threadId: one, cli: ended, after: 5, groups: [ended], output })
          yield* recover
          yield* closed(dirs, one)
          assert.include(textOf(yield* postedByRuntime(one)), `Its output is in \`${output}\`.`)
          yield* leaveWake(dirs, { threadId: two, cli: ended, after: 7, groups: [ended], task: 'build', output })
          yield* leaveWake(dirs, { threadId: two, cli: ended, after: 9, groups: [ended], task: 'lint', output: gone })
          yield* recover
          yield* closed(dirs, two)
          const told = textOf(yield* postedByRuntime(two))
          assert.include(told, `- "build": \`${output}\``)
          assert.include(told, '"lint"')
          assert.notInclude(told, gone)
        }),
      )
    }),
  )

  live('stays while its job may still run, over a restart too, and is told once at its end', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const job = yield* outliving
      const threadId = yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const thread = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveWake(dirs, { threadId: thread, cli: ended, after: 3, groups: [job.pid] })
          yield* recover
          yield* eventually(
            Effect.sync(() => helper.attached),
            attached => attached > 0,
          )
          yield* eventually(working(thread), count => count === 1)
          assert.strictEqual(helper.using, 0, 'the present helper is not held meanwhile')
          assert.strictEqual(yield* toldOf(thread), 0)

          return thread
        }),
      )
      assert.lengthOf(yield* wakesOf(dirs, ended), 1, 'a server that stops leaves the wake to the next one')
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const helper = yield* present(dirs)
          yield* recover
          yield* eventually(
            Effect.sync(() => helper.attached),
            attached => attached > 0,
          )
          assert.strictEqual(yield* working(threadId), 1)
          assert.strictEqual(helper.using, 0)
          assert.strictEqual(yield* toldOf(threadId), 0)
          yield* job.kill({ killSignal: 'SIGKILL' })
          yield* closed(dirs, threadId)
          assert.strictEqual(yield* toldOf(threadId), 1)
        }),
      )
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          yield* leaveWake(dirs, { threadId, cli: ended, after: 7, groups: [ended] })
          yield* recover
          yield* closed(dirs, threadId)
          assert.strictEqual(yield* toldOf(threadId), 1, 'the next server does not say it again')
        }),
      )
    }),
  )

  // 2026-12-26: a job started at the line an earlier CLI had one at found that one's ended run, and its thread read finished.
  live('ends the wait an earlier build opened for it, and leaves the line free for the next CLI', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const [job, next] = [yield* outliving, yield* outliving]
      const old = `background-${keeperId}-3`
      const threadId = yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const thread = yield* newThread
          yield* present(dirs)
          yield* leaveWake(dirs, { threadId: thread, cli: ended, after: 3, groups: [job.pid] })
          yield* recover
          yield* eventually(waitsOf(thread), waits => waits[old] === 'waiting')

          return thread
        }),
      )
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const helper = yield* present(dirs)
          yield* recover
          yield* eventually(
            Effect.sync(() => helper.attached),
            attached => attached > 0,
          )
          assert.deepStrictEqual(yield* waitsOf(threadId), { [old]: 'waiting' }, 'the same wait, found under its old id')
          yield* job.kill({ killSignal: 'SIGKILL' })
          yield* closed(dirs, threadId)
          assert.deepStrictEqual(yield* waitsOf(threadId), { [old]: 'completed' })
          const cli = ended + 1
          yield* leaveWake(dirs, { threadId, cli, runCli: cli, after: 3, groups: [next.pid], task: 'lint' })
          yield* recover
          yield* eventually(working(threadId), count => count === 1)
          assert.deepStrictEqual(yield* waitsOf(threadId), { [old]: 'completed', [`background-${keeperId}-${String(cli)}-3`]: 'waiting' })
        }),
      )
    }),
  )

  live('is taken over once when the server that armed it ends later, however often this one looks', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const job = yield* outliving
      const reported = ended + 1
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const threadId = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveEnds(dirs, [{ keeper: reported, cause: 'idle' }])
          yield* recover
          // Found by the look alone: no recovery pass follows.
          yield* leaveWake(dirs, { threadId, cli: ended, after: 3, groups: [job.pid] })
          yield* eventually(working(threadId), count => count === 1)
          yield* eventually(
            Effect.sync(() => helper.attached),
            attached => attached > 0,
          )
          // Each of these is closed by a look of its own, so three more have passed over the first wake.
          for (const after of [5, 7, 9]) {
            yield* leaveWake(dirs, { threadId, cli: reported, after, task: 'lint' })
            yield* eventually(wakesOf(dirs, reported), files => files.length === 0)
          }
          yield* eventually(working(threadId), count => count === 1)
          assert.lengthOf(yield* wakesOf(dirs, ended), 1)
          assert.strictEqual(helper.attached, 1, 'the present helper got one reader')
          assert.lengthOf(yield* postedByRuntime(threadId), 0)
          yield* job.kill({ killSignal: 'SIGKILL' })
          yield* closed(dirs, threadId)
          assert.lengthOf(yield* postedByRuntime(threadId), 1)
          assert.strictEqual(yield* toldOf(threadId), 1)
        }),
      )
    }),
  )

  live('is told once its job ends, also when the present helper has left as idle by then', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const job = yield* outliving
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const threadId = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveWake(dirs, { threadId, cli: ended, after: 3, groups: [job.pid] })
          yield* recover
          yield* eventually(
            Effect.sync(() => helper.attached),
            attached => attached > 0,
          )
          yield* leaveEnds(dirs, [
            { keeper: ended, cause: 'kill' },
            { keeper: process.pid, cause: 'idle' },
          ])
          for (const suffix of ['json', 'spool.jsonl']) yield* fs.remove(path.join(dirs.home, 'agent-runtimes', 'keepers', `${keeperId}.${suffix}`))
          yield* recover
          assert.lengthOf(yield* wakesOf(dirs, ended), 1)
          assert.strictEqual(yield* toldOf(threadId), 0)
          yield* job.kill({ killSignal: 'SIGKILL' })
          yield* closed(dirs, threadId)
          assert.strictEqual(yield* toldOf(threadId), 1)
          assert.include(textOf(yield* messagesOf(threadId)), 'no report was received')
        }),
      )
    }),
  )

  live('is closed at the limit for jobs when nothing says which processes were its', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* during(
        optionsOf(dirs, { claudeBackgroundPinMs: 1_000 }),
        Effect.gen(function* () {
          const threadId = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveWake(dirs, { threadId, cli: ended, after: 3 })
          yield* leaveWake(dirs, { threadId, cli: ended, after: 5, task: 'lint' })
          yield* recover
          yield* eventually(working(threadId), count => count === 2)
          assert.strictEqual(yield* toldOf(threadId), 0)
          yield* closed(dirs, threadId)
          const told = yield* postedByRuntime(threadId)
          assert.lengthOf(told, 1)
          for (const task of ['Run the slow tests', 'lint']) assert.include(textOf(told), `"${task}"`)
          assert.include(textOf(yield* messagesOf(threadId)), 'may still be running')
          assert.strictEqual(helper.using, 0)
        }),
      )
    }),
  )
})

describe('a wake of the present helper', () => {
  live('keeps it in use while its job runs', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const threadId = yield* newThread
          const helper = yield* present(dirs)
          yield* leaveWake(dirs, { threadId, cli: process.pid, after: 0 })
          yield* recover
          yield* eventually(
            Effect.sync(() => helper.using),
            using => using === 1,
          )
          assert.strictEqual(yield* working(threadId), 1)
          assert.lengthOf(yield* wakesOf(dirs, process.pid), 1)
          assert.strictEqual(yield* toldOf(threadId), 0)
        }),
      )
    }),
  )
})

/** What the CLI prints when it answers a job's end by itself: `spent` is what its process has counted so far, `row` what this answer alone took. */
const ownAnswer = (spent: { readonly ms: number; readonly outputTokens: number; readonly row?: number }) => {
  const counted = (outputTokens: number) => ({ 'claude-opus-5-5': { inputTokens: 5, outputTokens } })

  return [
    { type: 'system', subtype: 'task_notification', task_id: 'task-1', status: 'completed', summary: 'tests passed', session_id: 'cli-session' },
    { type: 'system', subtype: 'init', session_id: 'cli-session', model: 'claude-opus-5-5' },
    { type: 'assistant', message: { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'the tests passed' }] }, session_id: 'cli-session' },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: 'cli-session',
      duration_api_ms: spent.ms,
      modelUsage: counted(spent.outputTokens),
      ...(spent.row === undefined ? {} : { model_usage_since_last_result: counted(spent.row) }),
      origin: { kind: 'task-notification' },
    },
  ].map(line => JSON.stringify(line))
}

describe('a turn the session starts by itself', () => {
  // Every such turn showed no speed (2026-12-26): it counted from what the turn before it had started from.
  live('takes the model time since the turn before it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const rows: Array<{ readonly outputTokens: number; readonly outputMs: number | undefined }> = []
      const meter = definePlugin({
        id: 'test-meter',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(usageRecord).observe({
            name: 'rows',
            tap: event =>
              Effect.sync(() => {
                if (event._tag === 'Succeeded') rows.push({ outputTokens: event.input.outputTokens, outputMs: event.input.outputMs })
              }),
          }),
        ]),
      })
      yield* during(
        { ...optionsOf(dirs), plugins: [meter] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* newThread
          const data = {
            agent: 'claude-code',
            sessionId: 'cli-session',
            spent: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costMicros: 0, modelTime: { ms: 1_000, outputTokens: 100 } },
          }
          yield* kernel
            .invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Extension', kind: sessionSpentKind, data }] })
            .pipe(withInvocation({ participant: { id: 'agent:claude-code', kind: 'agent' }, scope: {}, correlationId: 'the-turn-before' }))
          yield* present(dirs, ownAnswer({ ms: 1_500, outputTokens: 140, row: 40 }))
          yield* leaveWake(dirs, { threadId, cli: process.pid, after: 0 })
          yield* recover
          yield* eventually(
            Effect.sync(() => rows.length),
            count => count > 0,
          )
        }),
      )
      assert.deepStrictEqual(rows, [{ outputTokens: 40, outputMs: 500 }])
    }),
  )

  // The check of 2026-12-27 found 3 of about 80 wrong calls: its own test data named both by one id, which no turn does.
  live('stores a total and a call that the search for twice-counted calls finds together', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const wrong = yield* during(
        optionsOf(dirs),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* newThread
          const dayNow = Effect.map(Clock.currentTimeMillis, at => new Date(at).toISOString().slice(0, 10))
          const from = yield* dayNow
          // The first answer says what it took; the second only repeats what the process counted, as a resumed one did.
          yield* present(dirs, [...ownAnswer({ ms: 500, outputTokens: 40, row: 40 }), ...ownAnswer({ ms: 1_500, outputTokens: 900 })])
          yield* leaveWake(dirs, { threadId, cli: process.pid, after: 0 })
          yield* recover
          const check = Effect.flatMap(dayNow, to => Effect.forEach(new Set([from, to]), days => kernel.invoke(usageCheck, { days })))
          const checks = yield* eventually(check, answers => answers.reduce((sum, { checked }) => sum + checked, 0) === 2)

          return checks.flatMap(answer => answer.wrong)
        }),
      )
      assert.deepStrictEqual(
        wrong.map(({ fault, certainty, recorded }) => ({ fault, certainty, outputTokens: recorded.outputTokens })),
        [{ fault: 'resumed-total', certainty: 'proven', outputTokens: 900 }],
      )
    }),
  )
})
