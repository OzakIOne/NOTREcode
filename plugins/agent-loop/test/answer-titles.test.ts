import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate, threadsTurns } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { answerTitles } from '../src/answer-titles.ts'
import { type GivenAnswer, QuestionAnswers } from '../src/question-answers.ts'
import { SubagentQuestions } from '../src/subagent-question.ts'

/** The Messages list and the turn rail name a message by its turn's label: for answers, never the ids an agent reads. */

const alice = human('alice')
const id = '0b1f5f0e-7f0c-4b51-9a37-3f4c1d2e5a60'

const given = (answer: Partial<GivenAnswer>): GivenAnswer => ({
  questionId: id,
  question: 'Which database?',
  selected: ['Postgres'],
  custom: null,
  how: 'answered',
  ...answer,
})

const text = (words: string) => ({ _tag: 'Text' as const, text: words })
const record = (answers: ReadonlyArray<GivenAnswer>) => [
  { _tag: 'Extension' as const, kind: QuestionAnswers.partKind, data: { answers } },
  text(QuestionAnswers.text(answers)),
]

describe('the turn an answers message opens', () => {
  it.live('is named by its questions and what was said, for a person and an agent; other words stay', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([
        threadsPlugin,
        definePlugin({ id: 'agent-loop', version: '0.0.0', operations: [], setup: Effect.succeed([answerTitles]) }),
      ])
      const { id: thread } = yield* kernel.invoke(threadsCreate, { title: 'Release' }).pipe(withInvocation(alice))
      const several = [given({ custom: 'already in prod' }), given({ question: 'At night?', selected: [] })]
      const long = [given({}), given({ question: `Should ${'the very long name of the thing '.repeat(4)}stay?`, selected: ['Yes'] })]
      const asked = { threadId: 't-docs', threadTitle: 'Write the docs', questions: [{ id, question: 'Which tone?', options: [{ label: 'Formal' }] }] } as const
      const sent = [
        record([given({})]),
        record(several),
        // Stored before answers had a part of their own.
        [text(QuestionAnswers.text([given({ how: 'late' })]))],
        record(long),
        [text(`[answer] Question ${id} (“ is how it starts`)],
        [text('3 answers, sent together: nice')],
        [{ _tag: 'Extension' as const, kind: SubagentQuestions.partKind, data: asked }, text(SubagentQuestions.text(asked, 240))],
        [text(SubagentQuestions.text(asked, 240))],
      ]
      yield* Effect.forEach(sent, parts => kernel.invoke(messagesSend, { thread, parts }).pipe(withInvocation(alice)), { discard: true })
      const labels = kernel.invoke(threadsTurns, { thread }).pipe(Effect.map(page => page.turns.map(turn => turn.label)))
      const read = yield* labels.pipe(withInvocation(alice))
      assert.deepStrictEqual(read.slice(0, 3), [
        'Which database? → Postgres',
        'Which database? → Postgres, “already in prod” · At night? → skipped it',
        'Which database? → Postgres',
      ])
      assert.match(read[3] ?? '', /^Which database\? → Postgres · Should the very long .*…$/u)
      assert.strictEqual(read[3]?.length, 120)
      assert.deepStrictEqual(read.slice(4), [
        `[answer] Question ${id} (“ is how it starts`,
        '3 answers, sent together: nice',
        'Write the docs asks: · Which tone? · - Formal',
        'Write the docs asks: · Which tone? · - Formal',
      ])
      const asAgent = yield* labels.pipe(withInvocation(agent('agent:coder', { onBehalfOf: alice.participant, scope: { thread }, correlationId: 'read' })))
      assert.deepStrictEqual(asAgent, read)
    }).pipe(Effect.provide(temporaryDatabase('answer-titles.db')), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
