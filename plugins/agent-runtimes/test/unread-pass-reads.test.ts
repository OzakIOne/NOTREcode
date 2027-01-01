import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { localParticipant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList, runsRecover } from '@notrecode/runs'
import { messagesSend } from '@notrecode/threads/contracts'
import { Clock, Effect, Logger, Queue, Ref, Schema } from 'effect'
import { vibeRuntime } from '../src/index.ts'
import { live, scratch, session, spawns, threadWith, withSpawner } from './harness.ts'

const claudeTurnKind = 'agent.external.claude-code'
const vibeTurnKind = 'agent.external.vibe'

/** The current clock two minutes ahead: the threads of the test were last touched a while ago, as at a real start. */
const later = Effect.map(Clock.Clock, (base): Clock.Clock => {
  const millis = 120_000
  return {
    currentTimeMillisUnsafe: () => base.currentTimeMillisUnsafe() + millis,
    currentTimeMillis: Effect.sync(() => base.currentTimeMillisUnsafe() + millis),
    currentTimeNanosUnsafe: () => base.currentTimeNanosUnsafe() + BigInt(millis) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => base.currentTimeNanosUnsafe() + BigInt(millis) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: base.monotonicTimeNanos,
    sleep: duration => base.sleep(duration),
  }
})

/** One recovery pass, waited for until it went through its threads (it runs beside `runs.recover`): what it read, per runtime. */
const passes = Effect.gen(function* () {
  const ended = yield* Queue.unbounded<{ readonly kind: string; readonly read: number }>()
  const logger = Logger.make<unknown, void>(options => {
    const line = JSON.stringify(options.message)
    if (!line.includes('resumed the input turns left unread')) return
    const kind = /"kind":"([^"]+)"/u.exec(line)?.[1]
    const read = Number(/"read":(\d+)/u.exec(line)?.[1] ?? Number.NaN)
    if (kind !== undefined) Queue.offerUnsafe(ended, { kind, read })
  })
  const clock = yield* later

  return {
    layer: Logger.layer([logger], { mergeWithExisting: false }),
    pass: (kinds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invoke(runsRecover, {})
        const reads = new Map<string, number>()
        while (kinds.some(kind => !reads.has(kind))) {
          const line = yield* Queue.take(ended)
          reads.set(line.kind, line.read)
        }

        return reads
      }).pipe(Effect.provideService(Clock.Clock, clock), Effect.timeout('10 seconds')),
  }
})

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

/** An agent's mail in the thread, as `agents.send` posts it: `quiet` is a mail that wakes no turn of its own. */
const mail = (threadId: string, text: string, quiet: boolean) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(messagesSend, {
      thread: threadId,
      parts: [
        { _tag: 'Text', text },
        { _tag: 'Extension', kind: 'agent-mail', data: { wake: !quiet } },
      ],
    }),
  ).pipe(
    withInvocation({
      participant: { id: 'mail:thread-sender', kind: 'automation', onBehalfOf: localParticipant },
      scope: { thread: threadId },
      correlationId: `mail:${text}`,
    }),
  )

/** `goals.get` by id: this package depends on no goals plugin, which the runtime loads as a built-in. */
const goalsGet = defineOperation({ id: 'goals.get', kind: 'query', input: Schema.Unknown, output: Schema.Unknown })
const decodeGoalRead = Schema.decodeUnknownSync(Schema.Struct({ goal: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)), events: Schema.Unknown }))
const decodeCreated = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))

/**
 * Shows every goal as paused while `paused` holds. A real `goals.resume` starts a round itself, which posts in the thread;
 * this makes a goal live again while the thread stays as it was.
 */
const pausedGoals = (paused: Ref.Ref<boolean>) =>
  definePlugin({
    id: 'fixture-paused-goals',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(goalsGet).around({
        name: 'paused',
        wrap: next => input =>
          Effect.gen(function* () {
            const read = yield* next(input)
            if (!(yield* Ref.get(paused))) return read
            const { goal, events } = decodeGoalRead(read)

            return { goal: goal === null ? null : { ...goal, phase: 'paused', reason: { code: 'user', message: 'paused for this test' } }, events }
          }),
      }),
    ]),
  })

const runsOf = (threadId: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(runsList, { threadId, limit: 10 }))

describe('the passes of one server start', () => {
  live(
    'a second pass reads no thread the first found nothing to start in, and names the exit it still reads',
    () =>
      Effect.gen(function* () {
        const { layer, pass } = yield* passes
        const dirs = yield* scratch
        // Mail that arrived longer ago than a millisecond is old news at a start: the runtime of the thread leaves it alone.
        const vibe = withSpawner(
          vibeRuntime({ binary: process.execPath, args: [dirs.fakeVibe], auth: 'cli', unreadMailMaxAgeMs: 1, unreadMailSkips: [] }),
          NodeServices.layer,
        )
        yield* session(
          // Only a start by name may read this runtime's mail, as an installation sets it.
          { ...dirs, mode: 'both', plugins: [vibe], runtimeOptions: { unreadMailSkips: ['claude-code'] } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const quiet = yield* threadWith('first task')
            const isolated = yield* threadWith('judge this')
            const byName = yield* threadWith('first task')
            const old = yield* threadWith('first task')
            yield* kernel.invoke(agentRun, { threadId: quiet, agent: 'claude-code', wait: true })
            yield* kernel.invoke(agentRun, { threadId: isolated, agent: 'claude-code', isolation: 'no-tools', wait: true })
            yield* kernel.invoke(agentRun, { threadId: byName, agent: 'claude-code', wait: true })
            yield* kernel.invoke(agentRun, { threadId: old, agent: 'vibe', wait: true })
            yield* mail(quiet, 'Ack, landed', true)
            yield* say(isolated, 'for the next turn')
            yield* mail(byName, 'Ack, landed', false)
            yield* mail(old, 'Ack, landed', false)

            const first = yield* pass([claudeTurnKind, vibeTurnKind])
            assert.strictEqual(first.get(claudeTurnKind), 3, 'the first pass looks at each of the runtime’s three threads')
            assert.strictEqual(first.get(vibeTurnKind), 1)

            // Four exits start nothing: a message that wakes no turn, a turn kept apart (`isolation`), mail only a start
            // by name may read, and mail older than the runtime's limit. A pass keeps the three whose verdict depends on
            // what the thread holds, and a new post moves `updatedAt` to bring one back. `UnreadMail.startsByName` reads a
            // setting no message carries: a person who turns it off moves nothing here, so that thread is looked at again.
            const second = yield* pass([claudeTurnKind, vibeTurnKind])
            assert.deepStrictEqual(
              { claude: second.get(claudeTurnKind), vibe: second.get(vibeTurnKind) },
              { claude: 1, vibe: 0 },
              'the second pass reads only the thread whose skip a setting decides',
            )
            for (const threadId of [quiet, isolated, byName, old]) assert.lengthOf(yield* runsOf(threadId), 1, 'a pass started no turn')
          }),
        ).pipe(Effect.provide(layer))
      }),
    spawns(5),
  )

  live(
    'a thread whose goal round a pass left out is read again once the goal is live, with nothing new posted',
    () =>
      Effect.gen(function* () {
        const { layer, pass } = yield* passes
        const dirs = yield* scratch
        const paused = yield* Ref.make(true)
        yield* session(
          { ...dirs, mode: 'claude', plugins: [pausedGoals(paused)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first task')
            yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
            const goal = yield* kernel.invokeEncoded('goals.create', {
              threadId,
              objective: 'Ship the parser fix',
              maxRounds: 30,
              start: false,
              route: { model: 'claude-code/sonnet', account: null, effort: null },
            })
            const goalId = decodeCreated(goal).id
            // The goal's first round, left out while its goal is paused, beside a mail that wakes no turn.
            yield* kernel.invoke(messagesSend, {
              thread: threadId,
              parts: [
                { _tag: 'Text', text: 'Round 1: carry on' },
                { _tag: 'Extension', kind: 'goals.round', data: { goalId, round: 0 } },
              ],
            })
            yield* mail(threadId, 'Ack, landed', true)

            assert.strictEqual((yield* pass([claudeTurnKind])).get(claudeTurnKind), 1)
            assert.lengthOf(yield* runsOf(threadId), 1, 'a paused goal’s round starts no turn')

            // The goal is live again and nothing moved in the thread: only a pass that read it again starts the round.
            yield* Ref.set(paused, false)
            assert.strictEqual((yield* pass([claudeTurnKind])).get(claudeTurnKind), 1, 'the second pass reads the thread again')
            assert.lengthOf(yield* runsOf(threadId), 2, 'the second pass starts the round')
          }),
        ).pipe(Effect.provide(layer))
      }),
    spawns(2),
  )
})
