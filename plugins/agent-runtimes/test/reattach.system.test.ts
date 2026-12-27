import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { questionsAnswer, questionsList } from '@notrecode/agent-loop/questions'
import { subagentThreadPartKind } from '@notrecode/agent-runtime-contracts/ids'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { runsWatch } from '@notrecode/runs'
import { RunStates, runsDrive, runsLease } from '@notrecode/runs/contracts'
import { type Message, messagesList, messagesSend } from '@notrecode/threads/contracts'
import { Clock, Deferred, Effect, Option, Schema, Stream, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { firstBootInSetup, messagesOf, partsOf, session } from './harness.ts'
import { countOf, ended, eventually, serverProcess, shortLease, threadSaying, turnHome, turnsOf } from './turn-home.ts'
import type { TurnServerCommand } from './turn-server.ts'

/**
 * A server that takes a turn over goes on after the last message the turn stored, and leaves the thread, the usage and the
 * questions as one server would have. After the switch of 2026-12-24 20:53 it applied every line again: eleven of thirteen
 * turns said nothing new for more than nine minutes.
 */
firstBootInSetup()

const childOf = Schema.decodeUnknownOption(Schema.Struct({ threadId: Schema.String }))
const ids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** What messages say, without the names each home gives its runs and threads. A session marker is a reader's own note. */
const said = (messages: ReadonlyArray<Message>) =>
  messages
    .map(message => message.parts.filter(part => part._tag !== 'Extension' || part.kind !== 'agent.external.session'))
    .filter(parts => parts.length > 0)
    .map(parts => JSON.stringify(parts).replaceAll(ids, 'id'))

/** Everything one ended turn left: its thread and its subagent's, its journal of calls, its usage and its questions. */
const leftBy = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const messages = yield* messagesOf(threadId)
    const children = partsOf(messages).flatMap(part =>
      part._tag === 'Extension' && part.kind === subagentThreadPartKind ? Option.toArray(childOf(part.data)) : [],
    )
    const subagents = yield* Effect.forEach(children, child => Effect.map(messagesOf(child.threadId), said))
    const [run] = yield* turnsOf(threadId)
    const calls = yield* kernel.stream(runsWatch, { runId: run?.runId ?? '' }).pipe(
      Stream.takeUntil(({ event }) => event._tag === 'Lifecycle' && RunStates.isTerminal(event.state)),
      Stream.runCollect,
      Effect.map(events => [...events].flatMap(({ event }) => (event._tag === 'Progress' ? [`${event.key} ${event.phase}`] : []))),
    )
    const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
    const counted = usage.groups.find(group => group.key === threadId)
    const questions = yield* kernel.invoke(questionsList, { threadId, status: 'all' })

    return {
      state: run?.state,
      messages: said(messages),
      subagents,
      calls,
      usage: [counted?.calls, counted?.inputTokens, counted?.outputTokens, counted?.costMicros],
      questions: questions.map(each => [each.question, each.status]),
    }
  })

const openQuestion = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const open = yield* eventually('the question is open', kernel.invoke(questionsList, { threadId }), questions => questions.length > 0)
    assert.lengthOf(open, 1, 'the question is asked once')

    return open[0]?.id ?? ''
  })

const answer = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(questionsAnswer, { id: yield* openQuestion(threadId), selected: ['A'] })
  })

const finished = (threadId: string) => eventually('the turn ended', turnsOf(threadId), ended)

/** The turn, never interrupted: read once, compared with every interrupted one. */
const uninterrupted = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      const home = yield* turnHome
      yield* home.answerLate

      return yield* session(
        { ...home.options, runs: shortLease },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadSaying('take STEPS')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
          yield* answer(threadId)
          yield* finished(threadId)

          return yield* leftBy(threadId)
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
  ),
)

/**
 * The CLI read one answer to its question: the person's, whichever server passed it on. `again`: that server was killed
 * after it, so the next one, which cannot know the CLI read it, may repeat it word for word; Claude ignores the repeat.
 */
const heardOnce = (replies: ReadonlyArray<string>, again = false) => {
  assert.lengthOf(again ? [...new Set(replies)] : replies, 1, `the CLI got one answer: ${replies.join(' ')}`)
  assert.isAtMost(replies.length, 2, 'each server passes an answer on once')
  assert.include(replies[0], '"Which one?":"A"', 'the answer is what the person chose')
}

type HoldPost = NonNullable<Extract<typeof TurnServerCommand.Type, { readonly _tag: 'ask' }>['holdPost']>

/**
 * The first server runs the turn up to `hold` (its question answered first, or left open) and is killed there. `unseen`:
 * the answer comes while that server stands between storing the question and showing it in the thread.
 */
const interrupted = (options: { readonly hold: HoldPost | null; readonly answered: boolean; readonly unseen?: boolean }) =>
  Effect.gen(function* () {
    const whole = yield* uninterrupted
    assert.deepStrictEqual(whole.state, 'completed')
    const home = yield* turnHome
    yield* session(
      { ...home.options, runs: shortLease },
      Effect.gen(function* () {
        const threadId = yield* threadSaying('take STEPS')
        const other = yield* serverProcess({ ...home.dirs, runs: shortLease })
        const hold = options.hold === null ? {} : { holdPost: options.hold }
        const asks: HoldPost = { text: '"tool":"questions.ask"', at: 'before' }
        yield* other.tell({ _tag: 'ask', threadId, wait: false, ...(options.unseen === true ? { holdPost: asks } : hold) })
        if (options.unseen === true) yield* other.next('held')
        if (options.answered) yield* answer(threadId)
        else if (options.hold === null) yield* openQuestion(threadId)
        if (options.unseen === true) yield* other.tell({ _tag: 'go', ...hold })
        if (options.hold !== null) yield* other.next('held')
        yield* other.kill
        yield* home.answerLate
        if (!options.answered) yield* answer(threadId)
        yield* finished(threadId)
        assert.deepStrictEqual(yield* leftBy(threadId), whole)
        assert.lengthOf(yield* home.read, 1, 'the CLI read the message once')
        heardOnce(yield* home.replies, options.answered)
      }).pipe(Effect.scoped),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Waits until this server drives the turn the other one began: its claim lapsed. */
const takenFrom = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const [run] = yield* turnsOf(threadId)
    yield* eventually('this server took the turn', kernel.invoke(runsLease, { runId: run?.runId ?? '' }), lease => lease.epoch > 1 && lease.owner !== null)
  })

/** A server that never learns by itself that its claim is gone; `lapse` ends that claim, however slow the host is. */
const unaware = { ...shortLease, lease: 120_000, heartbeat: 60_000 }

/**
 * The server that takes the turn over, seen from inside: `lapse` ends the other server's claim now. With `parks` it stops
 * once the turn is its own and before it reaches the CLI: `arrived`, then `release`.
 */
const successor = (parks: boolean) =>
  Effect.gen(function* () {
    const database = yield* Deferred.make<SqlClient.SqlClient>()
    const arrived = yield* Deferred.make<void>()
    const released = yield* Deferred.make<void>()
    if (!parks) yield* Deferred.succeed(released, undefined)
    const plugin = definePlugin({
      id: 'test-takes-over',
      version: '1.0.0',
      setup: Effect.gen(function* () {
        yield* Deferred.succeed(database, yield* SqlClient.SqlClient)

        return [
          contribute(runsDrive).around({
            name: 'arrives',
            wrap: next => input => Effect.andThen(Effect.andThen(Deferred.succeed(arrived, undefined), Deferred.await(released)), next(input)),
          }),
        ]
      }),
    })
    const lapse = (threadId: string) =>
      Effect.gen(function* () {
        const sql = yield* Deferred.await(database)
        const now = yield* Clock.currentTimeMillis
        yield* sql`UPDATE runs SET lease_until = ${now} WHERE thread_id = ${threadId}`
      })

    return { plugin, lapse, arrived: Deferred.await(arrived), release: Deferred.succeed(released, undefined) }
  })

/** The first server loses its claim on the turn while it still runs, and goes on later: what it then does is `wakes`. */
const outlived = (options: {
  readonly runs: { readonly lease: number; readonly heartbeat: number; readonly timerPollInterval: number }
  readonly hold: HoldPost | null
  /** `wakes` already waited for it to leave the turn. */
  readonly leavesEarly?: boolean
  /** The server that takes the turn over waits to be released before it reaches the CLI. */
  readonly parks?: boolean
  readonly wakes: (at: {
    readonly threadId: string
    readonly first: Effect.Success<ReturnType<typeof serverProcess>>
    readonly second: Effect.Success<ReturnType<typeof successor>>
  }) => Effect.Effect<void, unknown, Kernel>
}) =>
  Effect.gen(function* () {
    const whole = yield* uninterrupted
    const home = yield* turnHome
    const second = yield* successor(options.parks === true)
    yield* session(
      { ...home.options, runs: shortLease, plugins: [second.plugin] },
      Effect.gen(function* () {
        const threadId = yield* threadSaying('take STEPS')
        const first = yield* serverProcess({ ...home.dirs, runs: options.runs })
        yield* first.tell({ _tag: 'ask', threadId, wait: false, ...(options.hold === null ? {} : { holdPost: options.hold }) })
        if (options.hold === null) yield* openQuestion(threadId)
        else yield* first.next('held')
        yield* options.wakes({ threadId, first, second })
        yield* home.answerLate
        yield* finished(threadId)
        if (options.leavesEarly !== true) yield* first.next('left')
        assert.deepStrictEqual(yield* leftBy(threadId), whole)
        assert.lengthOf(yield* home.read, 1, 'the CLI read the message once')
        heardOnce(yield* home.replies)
      }).pipe(Effect.scoped),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/**
 * What the server that takes over does before its first new message: how often it asks the store for one message or sends
 * one, how many of the agent's own messages it reads, and how often it reads the session's file.
 */
const callsBeforeNew = (old: number) =>
  Effect.gen(function* () {
    const home = yield* turnHome
    let calls = 0
    let ownRows = 0
    let fileReads = 0
    let counting = true
    const recording = Tracer.make({
      span: options => {
        if (counting && options.name === 'keeper spool file read') fileReads += 1

        return new Tracer.NativeSpan(options)
      },
    })
    const counted = definePlugin({
      id: 'test-counts-store-calls',
      version: '1.0.0',
      setup: Effect.succeed([
        contribute(messagesList).around({
          name: 'counted',
          wrap: next => input => {
            if (counting && input.correlationId !== undefined) calls += 1
            return Effect.tap(next(input), page =>
              Effect.sync(() => {
                if (counting) ownRows += page.messages.filter(message => message.author.kind === 'agent').length
              }),
            )
          },
        }),
        contribute(messagesSend).around({
          name: 'counted',
          wrap: next => input => {
            if (JSON.stringify(input.parts).includes('last words')) counting = false
            if (counting) calls += 1
            return next(input)
          },
        }),
      ]),
    })
    yield* session(
      { ...home.options, runs: shortLease, plugins: [counted] },
      Effect.gen(function* () {
        const threadId = yield* threadSaying(`take STEPS${String(old)}`)
        const other = yield* serverProcess({ ...home.dirs, runs: shortLease })
        yield* other.tell({ _tag: 'ask', threadId, wait: false, holdPost: { text: 'words after the answer', at: 'after' } })
        yield* answer(threadId)
        yield* other.next('held')
        yield* other.kill
        calls = 0
        ownRows = 0
        fileReads = 0
        yield* home.answerLate
        yield* finished(threadId)
        assert.strictEqual(countOf(yield* messagesOf(threadId), 'last words'), 1)
      }).pipe(Effect.scoped),
    ).pipe(Effect.withTracer(recording))
    assert.isFalse(counting, 'the new message was posted here')

    return { calls, ownRows, fileReads }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const oldCalls = 60

/** The turn's old calls, its words and its last ones are in the thread once, in order. */
const toldOnce = (messages: ReadonlyArray<Message>) => {
  assert.deepStrictEqual(
    partsOf(messages).flatMap(part => (part._tag === 'ToolCall' && part.callId.startsWith('toolu-old-') ? [part.callId] : [])),
    Array.from({ length: oldCalls }, (_, at) => `toolu-old-${String(at)}`),
  )
  for (const words of ['first words', 'words after the answer', 'last words']) assert.strictEqual(countOf(messages, words), 1, words)
}

/** A long turn whose two servers are killed one after the other: the third one finds the place the second one left. */
const takenOverTwice = Effect.gen(function* () {
  const home = yield* turnHome
  const first = yield* serverProcess({ ...home.dirs, runs: shortLease })
  const threadId = yield* session(
    { ...home.options, runs: shortLease },
    Effect.gen(function* () {
      const thread = yield* threadSaying(`take STEPS${String(oldCalls)}`)
      yield* first.tell({ _tag: 'ask', threadId: thread, wait: false, holdPost: { text: 'words after the answer', at: 'after' } })
      yield* answer(thread)
      yield* first.next('held')

      return thread
    }),
  )
  yield* first.kill
  const second = yield* serverProcess({ ...home.dirs, runs: shortLease })
  yield* second.tell({ _tag: 'hold', holdPost: { text: 'last words', at: 'after' } })
  yield* second.next('ready')
  yield* home.answerLate
  yield* second.next('held')
  yield* second.kill
  let oldSends = 0
  const counted = definePlugin({
    id: 'test-counts-old-sends',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(messagesSend).around({
        name: 'counted',
        wrap: next => input => {
          if (JSON.stringify(input.parts).includes('old output')) oldSends += 1
          return next(input)
        },
      }),
    ]),
  })
  yield* session(
    { ...home.options, runs: shortLease, plugins: [counted] },
    Effect.gen(function* () {
      const [run] = yield* finished(threadId)
      assert.strictEqual(run?.state, 'completed')
      toldOnce(yield* messagesOf(threadId))
    }),
  )
  assert.strictEqual(oldSends, 0, 'no old line is worked on again')
  assert.lengthOf(yield* home.read, 1, 'the CLI read the message once')
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** One message comes in the middle of a long turn and one while no server drives it: the CLI reads each once, after the turn. */
const waitedMeanwhile = Effect.gen(function* () {
  const home = yield* turnHome
  yield* session(
    { ...home.options, runs: shortLease },
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const threadId = yield* threadSaying(`take STEPS${String(oldCalls)}`)
      const say = (text: string) => kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
      const other = yield* serverProcess({ ...home.dirs, runs: shortLease })
      yield* other.tell({ _tag: 'ask', threadId, wait: false, holdPost: { text: 'words after the answer', at: 'after' } })
      yield* answer(threadId)
      yield* other.next('held')
      yield* say('sent in the middle')
      yield* other.kill
      yield* say('sent while nobody drove')
      yield* home.answerLate
      // The stand-in CLI repeats what it reads, so a message it read once is in the thread twice.
      const waited = ['sent in the middle', 'sent while nobody drove']
      yield* eventually('the CLI read both', messagesOf(threadId), messages => waited.every(text => countOf(messages, text) > 1))
      yield* finished(threadId)
      const nothing = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true }))
      assert.strictEqual(nothing._tag, 'NothingToRun', 'nothing waits any more')
      const messages = yield* messagesOf(threadId)
      toldOnce(messages)
      for (const text of waited) assert.strictEqual(countOf(messages, text), 2, text)
    }).pipe(Effect.scoped),
  )
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

// Each case boots the built-in plugins twice, one of them in a process of its own; the first one the whole turn's too.
describe('a turn whose server is killed leaves what one server would have left', () => {
  it.live('before a message is stored', () => interrupted({ hold: { text: 'first words', at: 'before' }, answered: false }), 90_000)
  it.live('after a message is stored', () => interrupted({ hold: { text: 'first words', at: 'after' }, answered: false }), 90_000)
  it.live('in the middle of a call', () => interrupted({ hold: { text: '"tool":"Bash"', at: 'after' }, answered: false }), 90_000)
  it.live('while a subagent runs', () => interrupted({ hold: { text: 'words beside the helper', at: 'after' }, answered: false }), 90_000)
  it.live('with its question open', () => interrupted({ hold: null, answered: false }), 90_000)
  it.live('after its question was answered', () => interrupted({ hold: { text: 'words after the answer', at: 'after' }, answered: true }), 90_000)
  it.live(
    'after its question was answered before the thread showed it',
    () => interrupted({ hold: { text: 'words after the answer', at: 'after' }, answered: true, unseen: true }),
    90_000,
  )
})

// 2026-12-24 21:54: a server that stalled at the switch still drove five turns 6.6 s after the next one had taken them.
describe('a server that wakes up after another one took its turn leaves nothing in it', () => {
  it.live(
    'about to store a message, and long unaware that its claim is gone',
    () =>
      outlived({
        runs: unaware,
        hold: { text: 'first words', at: 'before' },
        wakes: ({ threadId, first, second }) =>
          Effect.gen(function* () {
            yield* second.lapse(threadId)
            yield* takenFrom(threadId)
            yield* openQuestion(threadId)
            yield* first.tell({ _tag: 'go' })
            yield* answer(threadId)
          }),
      }),
    90_000,
  )
  it.live(
    'waiting on its question, and long unaware that its claim is gone',
    () =>
      outlived({
        runs: unaware,
        hold: null,
        // It hears of the answer too, and leaves it to the server that has the turn.
        wakes: ({ threadId, second }) =>
          Effect.gen(function* () {
            yield* second.lapse(threadId)
            yield* takenFrom(threadId)
            yield* answer(threadId)
          }),
      }),
    90_000,
  )
  it.live(
    'about to ask its question, while the next server has not reached the CLI yet',
    () =>
      outlived({
        runs: unaware,
        hold: { text: 'words beside the helper', at: 'after' },
        leavesEarly: true,
        parks: true,
        wakes: ({ threadId, first, second }) =>
          Effect.gen(function* () {
            yield* second.lapse(threadId)
            yield* second.arrived
            yield* first.tell({ _tag: 'go' })
            yield* first.next('left')
            yield* second.release
            yield* answer(threadId)
          }),
      }),
    90_000,
  )
  it.live(
    'frozen while its question was open',
    () =>
      outlived({
        runs: shortLease,
        hold: null,
        leavesEarly: true,
        wakes: ({ threadId, first }) =>
          Effect.gen(function* () {
            yield* first.freeze
            yield* takenFrom(threadId)
            yield* first.thaw
            yield* first.next('left')
            yield* answer(threadId)
          }),
      }),
    90_000,
  )
})

describe('a turn taken over by another server', () => {
  it.live(
    'reads and asks the store as much before its first new message after 120 old calls as after 60, and reads the session file once',
    () =>
      Effect.gen(function* () {
        const long = yield* callsBeforeNew(120)
        const short = yield* callsBeforeNew(60)
        // Live, 2026-12-27: a turn of several days read its 39,695 messages back to find its last one.
        assert.deepStrictEqual([long.calls, long.ownRows], [short.calls, short.ownRows], 'store calls, own messages read')
        // It can be tens of megabytes, and took up to 5.3 s each time at the switch of 2026-12-24 21:54.
        assert.deepStrictEqual([long.fileReads, short.fileReads], [1, 1], 'the session file is read once')
      }),
    120_000,
  )
  it.live('finds its place again when the next server is killed too', () => takenOverTwice, 120_000)
  it.live('leaves what was sent meanwhile to the next turn, which reads it once', () => waitedMeanwhile, 90_000)
})
