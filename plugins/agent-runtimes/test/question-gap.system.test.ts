import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { questionsAnswer, questionsList } from '@notrecode/agent-loop/questions'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { firstBootInSetup, messagesOf, partsOf, session } from './harness.ts'
import { countOf, ended, eventually, serverProcess, shortLease, threadSaying, turnHome, turnsOf } from './turn-home.ts'

/**
 * What is sent while a turn waits on its question is read once, by the turn after it. The question's own rows, written
 * later than such a message, counted as an answer to it: the agent never read it (2026-12-27).
 */
firstBootInSetup()

const say = (threadId: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] }))

const mail = (threadId: string, text: string) =>
  say(threadId, text).pipe(withInvocation({ participant: { id: 'mail:agent:other', kind: 'automation' }, scope: {}, correlationId: 'by-mail' }))

const openQuestion = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const [question] = yield* eventually('the question is open', kernel.invoke(questionsList, { threadId }), questions => questions.length > 0)

    return question?.id ?? ''
  })

/** Answers the question, and waits until the thread shows the answer: what is sent next comes after it. */
const answer = (threadId: string, id: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(questionsAnswer, { id, selected: ['A'] })
    yield* eventually('the thread shows the answer', messagesOf(threadId), messages =>
      partsOf(messages).some(part => part._tag === 'ToolResult' && part.callId === `question:${id}`),
    )
  })

/** The stand-in CLI repeats what it reads, so a message it read once is in the thread twice. */
const readOnce = (threadId: string, texts: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* eventually('the CLI read every message', messagesOf(threadId), messages => texts.every(text => countOf(messages, text) > 1))
    yield* eventually('the turns ended', turnsOf(threadId), ended)
    const nothing = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true }))
    assert.strictEqual(nothing._tag, 'NothingToRun', 'nothing waits any more')
    const messages = yield* messagesOf(threadId)
    for (const text of ['take STEPS', ...texts]) assert.strictEqual(countOf(messages, text), 2, text)
  })

describe('what is sent while a question is open', () => {
  it.live(
    'is read once by the next turn, a message of a person and the mail of an agent alike',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        yield* session(
          { ...home.options, runs: shortLease },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadSaying('take STEPS')
            yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            const question = yield* openQuestion(threadId)
            yield* say(threadId, 'one before the answer')
            yield* mail(threadId, 'mail before the answer')
            yield* say(threadId, 'two before the answer')
            yield* answer(threadId, question)
            yield* say(threadId, 'one after it')
            yield* mail(threadId, 'mail after it')
            yield* home.answerLate
            yield* readOnce(threadId, ['one before the answer', 'mail before the answer', 'two before the answer', 'one after it', 'mail after it'])
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  )
  it.live(
    'is read when it is the only one',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        yield* home.answerLate
        yield* session(
          { ...home.options, runs: shortLease },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadSaying('take STEPS')
            yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            const question = yield* openQuestion(threadId)
            yield* say(threadId, 'alone before the answer')
            yield* answer(threadId, question)
            yield* readOnce(threadId, ['alone before the answer'])
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  )
  it.live(
    'is read once when another server takes the turn over meanwhile',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        yield* session(
          { ...home.options, runs: shortLease },
          Effect.gen(function* () {
            const threadId = yield* threadSaying('take STEPS')
            const other = yield* serverProcess({ ...home.dirs, runs: shortLease })
            yield* other.tell({ _tag: 'ask', threadId, wait: false })
            const question = yield* openQuestion(threadId)
            yield* say(threadId, 'sent to the first server')
            yield* other.kill
            yield* say(threadId, 'sent while nobody drove')
            yield* mail(threadId, 'mail while nobody drove')
            yield* home.answerLate
            yield* answer(threadId, question)
            yield* readOnce(threadId, ['sent to the first server', 'sent while nobody drove', 'mail while nobody drove'])
          }).pipe(Effect.scoped),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  )
})
