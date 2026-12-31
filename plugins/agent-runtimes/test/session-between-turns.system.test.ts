import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentRun, agentSteer } from '@notrecode/agent-loop'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList, runsStart } from '@notrecode/runs'
import { RunStates } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Option, Path, type Scope } from 'effect'
import { ClaudeSessions } from '../src/claude-session.ts'
import { KeeperClient } from '../src/keeper/client.ts'
import { SessionSpool } from '../src/session-spool.ts'
import { messagesOf, session } from './harness.ts'
import { countOf, eventually, sessionsOf, turnHome } from './turn-home.ts'

/**
 * A warm session prints text while no turn reads it: 6 of 442 texts were lost in one hour, each 4 to 28 s after the wake
 * that waited for it had left (2026-12-25). Each such text reaches its thread once, whether or not anybody writes again.
 */
const noted = 'noted the background result'
const notedSecond = 'noted the second background result'
/** What the task's own subagent prints, under the call that started it. */
const helperSaid = 'background done'
const kind = 'agent.external.claude-code'

const say = (thread: string, text: string) => Effect.flatMap(Kernel, kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

/** A message of the person and the turn that answers it. */
const asked = (threadId: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* say(threadId, text)
    const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    assert.strictEqual(run.state, 'completed')
  })

const runsOf = (threadId: string) => Effect.flatMap(Kernel, kernel => kernel.invoke(runsList, { threadId, limit: 50 }))

/** No run of the thread is left to read its session. */
const settled = (threadId: string) =>
  eventually('every run of the thread ended', runsOf(threadId), runs => runs.length > 0 && runs.every(run => RunStates.isTerminal(run.state)))

/** The wake that follows the task's end came and left without its report. */
const wakeLeft = (threadId: string) =>
  Effect.andThen(
    eventually('a wake of the thread ran', runsOf(threadId), runs => runs.some(run => run.runId.startsWith('wake-') && RunStates.isTerminal(run.state))),
    settled(threadId),
  )

const arrives = (threadId: string, text: string) => eventually(`the thread says: ${text}`, messagesOf(threadId), all => countOf(all, text) > 0)

/** The text is there once, also after the next turn read the session again. */
const onceForGood = (threadId: string, text: string) =>
  Effect.gen(function* () {
    yield* settled(threadId)
    assert.strictEqual(countOf(yield* messagesOf(threadId), text), 1)
    yield* asked(threadId, 'the next question')
    yield* settled(threadId)
    assert.strictEqual(countOf(yield* messagesOf(threadId), text), 1)
    assert.strictEqual(countOf(yield* messagesOf(threadId), 'echo: the next question'), 1)
  })

const newThread = Effect.flatMap(Kernel, kernel => Effect.map(kernel.invoke(threadsCreate, { title: 'between turns' }), thread => thread.id))

/** A home whose wakes leave soon when the CLI starts no turn of its own, as a wake leaves 5 s after it answered a steer. */
const scene = (runtimeOptions: { readonly claudeIdleMs?: number } = {}) =>
  Effect.map(turnHome, home => ({
    ...home,
    options: { ...home.options, runtimeOptions: { claudeSessions: true, claudeWakeIdleMs: 500, ...runtimeOptions } },
  }))

const spoolsOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const keepers = path.join(home, 'agent-runtimes', 'keepers')
    const names = (yield* fs.readDirectory(keepers)).filter(name => name.endsWith('.spool.jsonl'))

    return yield* Effect.forEach(names, name => fs.readFileString(path.join(keepers, name)).pipe(Effect.orElseSucceed(() => '')))
  })

const removeSpools = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const keepers = path.join(home, 'agent-runtimes', 'keepers')
    const names = (yield* fs.readDirectory(keepers)).filter(name => name.endsWith('.spool.jsonl'))
    assert.lengthOf(names, 1)
    yield* Effect.forEach(names, name => fs.remove(path.join(keepers, name)), { discard: true })
  })

const recordOf = (home: string) =>
  Effect.gen(function* () {
    const [runId] = yield* sessionsOf(home)

    return runId === undefined ? Option.none() : yield* KeeperClient.find({ home, runId })
  })

/** The session printed its report while no server ran. */
const printedAlone = (home: string) => eventually('the session printed its report', spoolsOf(home), spools => spools.some(text => text.includes(noted)))

const keeperGone = (home: string) => eventually('the session ended', recordOf(home), Option.isNone)

const filesGone = (home: string) => eventually('the file of the ended session is removed', spoolsOf(home), spools => spools.length === 0)

const onServer = (name: string, test: Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  // Real CLIs under real keepers, and up to two servers: 40 s, as in claude-live.system.test.ts.
  it.live(name, () => test.pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 90_000)

/** One server: a task was started, its end was read, and the wake left before the report. Answers the thread. */
const leftBeforeReport = (home: { readonly options: Parameters<typeof session>[0]; readonly endTask: Effect.Effect<void, unknown> }, known?: string) =>
  session(
    home.options,
    Effect.gen(function* () {
      const thread = known ?? (yield* newThread)
      const before = (yield* runsOf(thread)).length
      yield* asked(thread, 'start a BACKGROUND task')
      yield* home.endTask
      yield* eventually('the turn and its wake ran', runsOf(thread), runs => runs.length >= before + 2)
      yield* wakeLeft(thread)

      return thread
    }),
  )

describe('what a warm session prints while no turn reads it', () => {
  onServer(
    'a report after the wake left reaches the thread, and nobody writes again',
    Effect.gen(function* () {
      const { options, endTask, report } = yield* scene()
      yield* session(
        options,
        Effect.gen(function* () {
          const thread = yield* newThread
          yield* asked(thread, 'start a BACKGROUND task')
          yield* endTask
          yield* wakeLeft(thread)
          yield* report
          yield* arrives(thread, noted)
          yield* onceForGood(thread, noted)
        }),
      )
    }),
  )

  onServer(
    'a report after a wake that answered a steered message and left reaches the thread',
    Effect.gen(function* () {
      const { options, endTask, report } = yield* turnHome
      const claimed = yield* Deferred.make<string>()
      const go = yield* Deferred.make<void>()
      const held = definePlugin({
        id: 'test-holds-wake',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(runsStart).around({
            name: 'held',
            wrap: next => input =>
              input.runId?.startsWith('wake-') !== true || input.deferDrive === true
                ? next(input)
                : Effect.andThen(Effect.andThen(Deferred.succeed(claimed, input.runId), Deferred.await(go)), next(input)),
          }),
        ]),
      })
      yield* session(
        { ...options, plugins: [held] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* newThread
          yield* asked(thread, 'start a BACKGROUND task')
          yield* endTask
          const wake = yield* Deferred.await(claimed).pipe(Effect.timeout('20 seconds'))
          yield* kernel.invoke(agentSteer, { runId: wake, text: 'STEERED at its start' })
          yield* Deferred.succeed(go, undefined)
          yield* arrives(thread, 'echo: STEERED at its start')
          yield* wakeLeft(thread)
          yield* report
          yield* arrives(thread, noted)
          yield* onceForGood(thread, noted)
        }),
      )
    }),
  )

  onServer(
    'two reports with a turn between them each reach the thread once',
    Effect.gen(function* () {
      const { options, endTask, endSecondTask, report } = yield* scene()
      yield* session(
        options,
        Effect.gen(function* () {
          const thread = yield* newThread
          yield* asked(thread, 'start BACKGROUND2 tasks')
          yield* endTask
          yield* eventually('a wake ran', runsOf(thread), runs => runs.some(run => run.runId.startsWith('wake-') && RunStates.isTerminal(run.state)))
          yield* report
          yield* arrives(thread, noted)
          yield* asked(thread, 'a turn between them')
          yield* endSecondTask
          yield* arrives(thread, notedSecond)
          yield* onceForGood(thread, notedSecond)
          assert.strictEqual(countOf(yield* messagesOf(thread), noted), 1)
        }),
      )
    }),
  )

  onServer(
    'a report printed while no server ran reaches the thread after the restart',
    Effect.gen(function* () {
      const home = yield* scene()
      const thread = yield* leftBeforeReport(home)
      yield* home.report
      yield* printedAlone(home.dirs.home)
      yield* session(home.options, Effect.andThen(arrives(thread, noted), onceForGood(thread, noted)))
    }),
  )

  onServer(
    'the first message on a fresh reader keeps the report in the running session’s intact spool exactly once',
    Effect.gen(function* () {
      const home = yield* scene()
      const thread = yield* leftBeforeReport(home)
      yield* home.report
      yield* printedAlone(home.dirs.home)
      const record = Option.getOrThrow(yield* recordOf(home.dirs.home))
      const reader = { keeperId: record.runId, token: record.token }
      // A fresh process has no cursor for this keeper. Only the scratch reader forgets it, never the spool.
      assert.isDefined(ClaudeSessions.lastRead(reader))
      ClaudeSessions.read({ keeperId: record.runId, token: 'different-generation', seq: 0 })
      assert.isUndefined(ClaudeSessions.lastRead(reader))
      yield* session(
        home.options,
        Effect.gen(function* () {
          yield* asked(thread, 'right after the start')
          yield* arrives(thread, noted)
          assert.strictEqual(countOf(yield* messagesOf(thread), 'echo: right after the start'), 1)
          yield* onceForGood(thread, noted)
        }),
      )
      assert.lengthOf(yield* home.starts, 1, 'the same CLI answered both questions')
    }),
  )

  onServer(
    "a report reaches the thread with the next turn when the running session's file is gone",
    Effect.gen(function* () {
      const home = yield* scene()
      const thread = yield* leftBeforeReport(home)
      yield* home.report
      yield* printedAlone(home.dirs.home)
      yield* removeSpools(home.dirs.home)
      yield* session(home.options, Effect.andThen(asked(thread, 'right after the start'), onceForGood(thread, noted)))
      assert.lengthOf(yield* home.starts, 1, 'the turns joined the session that printed the report')
    }),
  )

  onServer(
    'a session that ended while no server ran keeps its report until the thread has it',
    Effect.gen(function* () {
      const home = yield* scene({ claudeIdleMs: 1_000 })
      const thread = yield* leftBeforeReport(home)
      yield* home.report
      yield* printedAlone(home.dirs.home)
      yield* keeperGone(home.dirs.home)
      yield* session(
        home.options,
        Effect.gen(function* () {
          yield* arrives(thread, noted)
          yield* filesGone(home.dirs.home)
          yield* onceForGood(thread, noted)
        }),
      )
    }),
  )

  onServer(
    'the reports of two CLIs of one session, printed at the same line, both reach the thread',
    Effect.gen(function* () {
      const home = yield* scene({ claudeIdleMs: 1_000 })
      const thread = yield* leftBeforeReport(home)
      const endsAlone = Effect.gen(function* () {
        yield* home.report
        yield* printedAlone(home.dirs.home)
        yield* keeperGone(home.dirs.home)
      })
      yield* endsAlone
      yield* session(home.options, Effect.andThen(arrives(thread, noted), filesGone(home.dirs.home)))
      // The next CLI has the session's name and counts its lines from 1 again.
      yield* home.holdAgain
      yield* leftBeforeReport(home, thread)
      yield* endsAlone
      yield* session(
        home.options,
        Effect.gen(function* () {
          yield* eventually('the thread has both reports', messagesOf(thread), all => countOf(all, noted) === 2)
          yield* filesGone(home.dirs.home)
          yield* settled(thread)
          assert.strictEqual(countOf(yield* messagesOf(thread), noted), 2)
        }),
      )
    }),
  )

  onServer(
    "a subagent's text nobody read reaches the subagent's thread, never the main one",
    Effect.gen(function* () {
      const home = yield* scene({ claudeIdleMs: 1_000 })
      const thread = yield* session(
        home.options,
        Effect.flatMap(newThread, id => Effect.as(asked(id, 'start a BACKGROUND task'), id)),
      )
      yield* home.endTask
      yield* home.report
      yield* printedAlone(home.dirs.home)
      yield* keeperGone(home.dirs.home)
      yield* session(
        home.options,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* arrives(thread, noted)
          yield* onceForGood(thread, noted)
          const main = yield* messagesOf(thread)
          assert.strictEqual(countOf(main, helperSaid), 0, 'the main thread does not say it as its own')
          const children = main
            .flatMap(message => message.parts)
            .flatMap(part => (part._tag === 'Extension' && part.kind === 'agent.subagent-thread' ? [part.data] : []))
          assert.lengthOf(children, 1)
          const others = (yield* kernel.invoke(threadsList, { localOnly: true })).threads.filter(each => each.id !== thread)
          assert.lengthOf(others, 1)
          assert.deepStrictEqual(children, [{ parent: 'toolu-task-1', threadId: others[0]?.id ?? '' }])
          assert.strictEqual(countOf(yield* messagesOf(others[0]?.id ?? ''), helperSaid), 1)
        }),
      )
    }),
  )

  onServer(
    'the main thread has its report when the thread of a subagent that spoke before it cannot be made',
    Effect.gen(function* () {
      const home = yield* scene({ claudeIdleMs: 1_000 })
      const thread = yield* session(
        home.options,
        Effect.flatMap(newThread, id => Effect.as(asked(id, 'start a BACKGROUND task'), id)),
      )
      yield* home.endTask
      yield* home.report
      yield* printedAlone(home.dirs.home)
      yield* keeperGone(home.dirs.home)
      const refuses = definePlugin({
        id: 'test-refuses-threads',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(threadsCreate).admit({ name: 'no-new-thread', guard: () => Effect.succeed(Verdict.deny('no new thread in this test')) }),
        ]),
      })
      yield* session(
        { ...home.options, plugins: [refuses] },
        Effect.gen(function* () {
          // The person's turn starts a new keeper, which takes the file away.
          yield* asked(thread, 'right after the start')
          yield* arrives(thread, noted)
          yield* onceForGood(thread, noted)
          assert.strictEqual(countOf(yield* messagesOf(thread), helperSaid), 0)
        }),
      )
    }),
  )

  // Before this, the new keeper was told it is done and its log was removed, after 10 s of waiting for it to leave.
  onServer(
    'a turn that is done with the file of an ended session leaves the running one that took its name alone',
    Effect.gen(function* () {
      const { options, dirs } = yield* scene()
      yield* session(
        options,
        Effect.gen(function* () {
          const thread = yield* newThread
          yield* asked(thread, 'a first question')
          const running = Option.getOrThrow(yield* recordOf(dirs.home))
          yield* SessionSpool.release({ home: dirs.home, keeperId: running.runId, runId: 'wake-of-the-ended-one', threadId: thread, kind })
          assert.isTrue((yield* spoolsOf(dirs.home)).some(text => text.includes('echo: a first question')))
          yield* asked(thread, 'a second question')
          assert.strictEqual(Option.getOrThrow(yield* recordOf(dirs.home)).pid, running.pid)
        }),
      )
    }),
  )

  onServer(
    'a turn that is done with the file of an ended session waits for the turn that starts the next one',
    Effect.gen(function* () {
      const { options, dirs } = yield* scene()
      yield* session(
        options,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const thread = yield* newThread
          const keeperId = 'session-ended'
          const file = KeeperClient.spoolOf({ path, home: dirs.home, runId: keeperId })
          yield* fs.makeDirectory(path.dirname(file), { recursive: true })
          yield* fs.writeFileString(file, '')
          const starting = yield* ClaudeSessions.startLock(thread)
          yield* starting.take
          const done = yield* Effect.forkChild(SessionSpool.release({ home: dirs.home, keeperId, runId: 'wake-of-the-ended-one', threadId: thread, kind }))
          yield* eventually(
            'it waits for the lock',
            Effect.sync(() => ClaudeSessions.startingIn(thread)),
            users => users === 2,
          )
          assert.isTrue(yield* fs.exists(file))
          yield* starting.release
          yield* Fiber.join(done)
          assert.isFalse(yield* fs.exists(file))
        }).pipe(Effect.scoped),
      )
    }),
  )

  for (const next of ['nobody writes', 'the person writes at once'] as const)
    onServer(
      `a stopped session keeps its report until the thread has it: ${next}`,
      Effect.gen(function* () {
        const home = yield* scene()
        const thread = yield* leftBeforeReport(home)
        yield* home.report
        yield* printedAlone(home.dirs.home)
        yield* KeeperClient.stop(Option.getOrThrow(yield* recordOf(home.dirs.home)))
        yield* keeperGone(home.dirs.home)
        assert.isTrue((yield* spoolsOf(home.dirs.home)).some(text => text.includes(noted)))
        yield* session(
          home.options,
          Effect.gen(function* () {
            if (next === 'the person writes at once') yield* asked(thread, 'right after the start')
            yield* arrives(thread, noted)
            yield* onceForGood(thread, noted)
          }),
        )
      }),
    )
})
