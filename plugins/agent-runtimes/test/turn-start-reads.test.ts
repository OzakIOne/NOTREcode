import { TurnMessages } from '@notrecode/agent-loop/turn-messages'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { type Message, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Layer, Ref } from 'effect'
import { ExternalThreadHistory, steeredPartKind } from '../src/history.ts'

const agent = 'claude-code'
const who = (id: string, kind: Invocation['participant']['kind']): Invocation => ({ participant: { id, kind }, scope: {}, correlationId: `corr-${id}` })
const alice = who('human:alice', 'human')
const claude = who(`agent:${agent}`, 'agent')
const codex = who('agent:codex', 'agent')

/** One message of a thread: who wrote it, and for an answer the prompt its turn had read (absent: a direct post without proof of a read). */
interface Line {
  readonly by: Invocation
  readonly readThrough?: number
  readonly steered?: boolean
  readonly quiet?: boolean
  /** What a tool answered in this message. */
  readonly output?: string
}
const person: Line = { by: alice }
const answers = (count: number, readThrough?: number): ReadonlyArray<Line> =>
  Array.from({ length: count }, () => (readThrough === undefined ? { by: claude } : { by: claude, readThrough }))

const extrasOf = (line: Line): Message['parts'] => [
  ...(line.readThrough === undefined
    ? []
    : [{ _tag: 'Extension' as const, kind: 'agent.step', data: { runId: 'run', step: 1, promptThrough: line.readThrough } }]),
  ...(line.output === undefined ? [] : [{ _tag: 'ToolResult' as const, callId: 'call', output: line.output, isError: false }]),
  ...(line.quiet === true ? [{ _tag: 'Extension' as const, kind: 'agent-mail', data: { wake: false } }] : []),
  ...(line.steered === true ? [{ _tag: 'Extension' as const, kind: steeredPartKind, data: { runId: 'run' } }] : []),
]

/** A thread of these messages, how many of the agent's own were read since it was written, and how many of anyone's. */
const threadOf = <A, E>(
  lines: ReadonlyArray<Line>,
  use: (input: { readonly thread: string; readonly own: Ref.Ref<number>; readonly all: Ref.Ref<number> }) => Effect.Effect<A, E, Kernel>,
) =>
  Effect.gen(function* () {
    const own = yield* Ref.make(0)
    const all = yield* Ref.make(0)
    const kernel = yield* makeKernelWithBus([
      threadsPlugin,
      definePlugin({
        id: 'fixture-own-reads',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(messagesList).around({
            name: 'own-reads',
            band: 'innermost',
            wrap: next => input =>
              Effect.tap(next(input), page =>
                Effect.andThen(
                  Ref.update(all, count => count + page.messages.length),
                  Ref.update(own, count => count + page.messages.filter(message => message.author.id === claude.participant.id).length),
                ),
              ),
          }),
        ]),
      }),
    ])
    const thread = (yield* kernel.invoke(threadsCreate, { title: 'turns' }).pipe(withInvocation(alice))).id
    yield* Effect.forEach(lines, (line, index) =>
      kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: `line ${String(index + 1)}` }, ...extrasOf(line)] }).pipe(withInvocation(line.by)),
    )

    return yield* use({ thread, own, all }).pipe(Effect.provideService(Kernel, kernel), withInvocation(claude))
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }))))

/** The messages a turn would send, as the start of a turn works them out. */
const waitingIn = (messages: ReadonlyArray<Message>) => {
  const after = ExternalThreadHistory.lastOwnSeq(messages, agent)
  return ExternalThreadHistory.pending(messages, { after, through: Number.MAX_SAFE_INTEGER, agent }).map(message => message.seq)
}

const threads: ReadonlyArray<{ readonly name: string; readonly lines: ReadonlyArray<Line>; readonly waiting: ReadonlyArray<number> }> = [
  { name: 'a message after a long turn', lines: [person, ...answers(60, 1), person], waiting: [62] },
  { name: 'nothing new after a long turn', lines: [person, ...answers(60, 1)], waiting: [] },
  { name: 'a message the long turn did not read', lines: [person, ...answers(10, 1), person, ...answers(60, 1)], waiting: [12] },
  { name: 'one a later turn did read', lines: [person, ...answers(5, 1), person, ...answers(5, 7), ...answers(60, 1)], waiting: [] },
  { name: 'a direct post before any prompt was read', lines: [person, ...answers(1)], waiting: [1] },
  { name: 'a stamped reply after a direct post', lines: [person, ...answers(1), ...answers(1, 1)], waiting: [] },
  {
    name: 'one followed by a direct messages.send from the same agent',
    lines: [person, ...answers(5, 1), person, ...answers(1), ...answers(60, 1)],
    waiting: [7],
  },
  {
    name: 'one sent while a question written before this rule was open',
    lines: [person, ...answers(5, 1), person, ...answers(2), ...answers(5, 1)],
    waiting: [7],
  },
  { name: 'one sent while a question was open', lines: [person, ...answers(5, 1), person, ...answers(1, 1), ...answers(1, 0), ...answers(5, 1)], waiting: [7] },
  { name: 'a prompt whose turn was stopped on its question', lines: [person, ...answers(1, 1)], waiting: [] },
  { name: 'one steered into the turn', lines: [person, ...answers(5, 1), { by: alice, steered: true }, ...answers(60, 1)], waiting: [] },
  { name: "another agent's message", lines: [person, ...answers(5, 1), { by: codex }, ...answers(60, 1), person], waiting: [7, 68] },
  { name: 'an agent that never answered', lines: [person, { by: codex }], waiting: [1, 2] },
]

describe('what the start of a turn reads', () => {
  it.effect('another turn’s output alone cannot wake a turn, but mail and a person can', () =>
    threadOf([{ by: codex, readThrough: 0 }, { by: who('mail:quiet', 'agent'), quiet: true }, { by: who('mail:sender', 'agent') }, person], ({ thread }) =>
      Effect.gen(function* () {
        const messages = yield* ExternalThreadHistory.since({ threadId: thread, why: 'a test reads the whole thread' })
        assert.deepStrictEqual(
          messages.map(message => TurnMessages.wakes(message, 'agent:claude-code')),
          [false, false, true, true],
        )
      }),
    ),
  )

  it.effect('finds the messages the whole thread would', () =>
    Effect.forEach(threads, ({ name, lines, waiting }) =>
      threadOf(lines, ({ thread }) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(
            waitingIn(yield* ExternalThreadHistory.since({ threadId: thread, why: 'a test reads the whole thread' })),
            waiting,
            `${name}: whole`,
          )
          assert.deepStrictEqual(waitingIn(yield* ExternalThreadHistory.toFrontier({ threadId: thread, agent })), waiting, name)
        }),
      ),
    ),
  )

  // 2026-12-24: the last 60 turns read 13.8 MB of messages for prompts of 0.13 MB: a turn's own answers, up to 641 of them.
  it.effect("leaves the last turn's own messages where they are", () =>
    threadOf([person, ...answers(200, 1), person], ({ thread, own }) =>
      Effect.gen(function* () {
        const messages = yield* ExternalThreadHistory.toFrontier({ threadId: thread, agent })
        const history = yield* ExternalThreadHistory.since({
          threadId: thread,
          after: ExternalThreadHistory.lastOwnSeq(messages, agent),
          notBy: agent,
          why: 'a test',
        })
        assert.deepStrictEqual(waitingIn(messages), [202])
        assert.deepStrictEqual(
          history.map(message => message.seq),
          [202],
        )
        assert.strictEqual(yield* Ref.get(own), 24, 'one short page from the end holds 24 of the 200')
      }),
    ),
  )

  // 2027-01-01: a long thread moved to an agent that had only a notice there was read whole, tool outputs and all, by the
  // look for unread input at every server start, which ran out of memory each time.
  const moved: ReadonlyArray<Line> = [person, ...Array.from({ length: 300 }, (): Line => ({ by: codex, output: 'stored tool output' })), person]

  it.effect('a look for input past a seq leaves what lies before it unread, also for an agent that never answered', () =>
    threadOf(moved, ({ thread, all }) =>
      Effect.gen(function* () {
        const messages = yield* ExternalThreadHistory.toFrontier({ threadId: thread, agent, past: 301 })
        assert.strictEqual(ExternalThreadHistory.pendingThrough(messages, { after: 301, agent }), 302)
        assert.strictEqual(yield* Ref.get(all), 25, 'one short page from the end')
      }),
    ),
  )

  it.effect('a look past a seq finds all input after it when the agent answered since', () =>
    threadOf([person, ...answers(5, 1), person, ...answers(60, 1)], ({ thread }) =>
      Effect.gen(function* () {
        const messages = yield* ExternalThreadHistory.toFrontier({ threadId: thread, agent, past: 1 })
        assert.deepStrictEqual(waitingIn(messages), [7])
      }),
    ),
  )

  it.effect('an agent new to a thread gets its whole conversation, without the tool outputs', () =>
    threadOf(moved, ({ thread }) =>
      Effect.gen(function* () {
        const start = yield* ExternalThreadHistory.toFrontier({ threadId: thread, agent })
        const prompt = yield* ExternalThreadHistory.since({ threadId: thread, notBy: agent, why: 'a test reads what the prompt is made of' })
        for (const messages of [start, prompt]) {
          assert.strictEqual(waitingIn(messages).length, moved.length)
          const results = messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolResult' ? [part] : [])))
          assert.strictEqual(results.length, 300, 'which calls were answered stays')
          assert.isTrue(results.every(part => part.output === null))
        }
      }),
    ),
  )
})
