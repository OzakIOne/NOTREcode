import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { workstreamPlugin } from '@notrecode/workstream'
import { workstreamBoard } from '@notrecode/workstream/contracts'
import { Effect, Fiber, FileSystem, Path, type Scope } from 'effect'
import {
  questionOperations,
  questionsAsk,
  questionsAnswer,
  questionsLink,
  questionsList,
  questionsUnlink,
  type Question,
  type QuestionsOptions,
} from '@notrecode/agent-loop/questions'
import { questionContributions } from '@notrecode/agent-loop/question-contributions'

/**
 * The reverse of a question's link (`plugins/agent-loop/README.md`): a work item names
 * the questions it waits on, derived on every board read from the Questions plugin's own records. Nothing is stored on
 * the item and nothing is imported between the plugins: the workstream reads `questions.list` through the kernel, so the
 * link stays the single source of truth and an answered or unlinked question drops out without a write.
 */

const alice = human('alice')

const database = temporaryDatabase('questions-work-items.db')

const questionsUnderTest = (options: QuestionsOptions) =>
  definePlugin({ id: 'agent-loop', version: '0.0.0', operations: questionOperations, setup: questionContributions(options) })

const agentIn = (thread: string, runId: string): Invocation => agent('agent:coder', { onBehalfOf: alice.participant, scope: { thread }, correlationId: runId })

/** A repository holding one item, so the board has a work item to read questions back onto. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'plans', 'work', 'web.md'), ['---', 'work: workstream', 'id: wsqt0001', '---', '# Questions on items'].join('\n'))
  yield* fs.writeFileString(
    path.join(root, 'plans', 'work', 'files.md'),
    [
      '---',
      'work: plan',
      'id: pnqt0001',
      'workstream: wsqt0001',
      '---',
      '# Files panel',
      '- [ ] Highlight the lines ^aaaa0001',
      '- [ ] Publish the fix; starts on the answer ^aaaa0002',
      '- [ ] Fix the other holes; starts on the answer ^aaaa0003',
      '- [ ] Fix the slot race once the fix is out waits:aaaa0002 ^aaaa0004',
    ].join('\n'),
  )

  return root
})

const withKernel = <A, E>(body: (kernel: KernelShape, root: string) => Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    const root = yield* repository
    const kernel = yield* makeKernelWithBus([threadsPlugin, questionsUnderTest({}), workstreamPlugin({ roots: ['plans'] })])
    return yield* body(kernel, root)
  }).pipe(Effect.provide(database), Effect.scoped, Effect.provide(NodeServices.layer))

/** An open question asked in a turn of `thread`: the ask fiber and the stored record. */
const asked = (kernel: KernelShape, thread: string, question: string, runId: string) =>
  Effect.gen(function* () {
    const asking = yield* kernel
      .invoke(questionsAsk, { questions: [{ question, options: [{ label: 'yes' }, { label: 'no' }] }] })
      .pipe(withInvocation(agentIn(thread, runId)), Effect.forkScoped)
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- waits for another fiber's insert, yielding between reads
    let found: Question | undefined
    while (found === undefined) {
      yield* Effect.yieldNow
      const listed = yield* kernel.invoke(questionsList, { status: 'open' }).pipe(withInvocation(alice))
      found = listed.find(each => each.question === question)
    }

    return { asking, question: found }
  })

const rowOf = (kernel: KernelShape, root: string, id: string) =>
  Effect.gen(function* () {
    const board = yield* kernel.invoke(workstreamBoard, { roots: [root], now: 1_000 }).pipe(withInvocation(alice))
    const row = board.rows.find(each => each.id === id)
    assert.ok(row !== undefined, `the plan holds ${id}`)

    return row
  })

const itemIn = (kernel: KernelShape, root: string) =>
  Effect.gen(function* () {
    const board = yield* kernel.invoke(workstreamBoard, { roots: [root], now: 1_000 }).pipe(withInvocation(alice))

    const item = board.rows.find(row => row.id === 'aaaa0001')
    assert.ok(item !== undefined, 'the plan holds the item the board reads')
    return item.waitingQuestions
  })

describe('workstream items: the questions they wait on', () => {
  it.live('an item names the open question that links to it, and waits on nothing once it is answered or unlinked', () =>
    withKernel((kernel, root) =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Questions on an item', project: root }).pipe(withInvocation(alice))
        const { asking, question } = yield* asked(kernel, thread.id, 'Ship on Friday?', 'run-item')

        assert.deepStrictEqual(yield* itemIn(kernel, root), [], 'a question nobody linked waits on nothing')

        yield* kernel.invoke(questionsLink, { id: question.id, kind: 'check', value: 'aaaa0001' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          (yield* itemIn(kernel, root)).map(each => [each.id, each.question]),
          [[question.id, 'Ship on Friday?']],
          'a check link names the item, and its words ride along so the sheet needs no second read',
        )

        // A plan link names the same item by its `#<id>` fragment: one question, one row, whatever the link kind.
        yield* kernel.invoke(questionsLink, { id: question.id, kind: 'plan', value: 'plans/work/files.md#aaaa0001' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          (yield* itemIn(kernel, root)).map(each => each.id),
          [question.id],
          'the same question never counts twice',
        )

        yield* kernel.invoke(questionsUnlink, { id: question.id, kind: 'check', value: 'aaaa0001' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          (yield* itemIn(kernel, root)).map(each => each.id),
          [question.id],
          'a plan link alone still names it',
        )
        yield* kernel.invoke(questionsUnlink, { id: question.id, kind: 'plan', value: 'plans/work/files.md#aaaa0001' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(yield* itemIn(kernel, root), [], 'unlinked, the item waits on nothing')

        yield* kernel.invoke(questionsLink, { id: question.id, kind: 'check', value: 'aaaa0001' }).pipe(withInvocation(alice))
        yield* kernel.invoke(questionsAnswer, { id: question.id, selected: ['yes'] }).pipe(withInvocation(alice))
        yield* Fiber.join(asking)
        assert.deepStrictEqual(yield* itemIn(kernel, root), [], 'answered, the question stops waiting: the link stays, the wait does not')
      }),
    ),
  )

  it.live('one answer frees every item its question holds, and an item that waits on another stays held until that one is built', () =>
    withKernel((kernel, root) =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Disclosure', project: root }).pipe(withInvocation(alice))
        const outcome = yield* kernel
          .invoke(questionsAsk, {
            wait: false,
            questions: [
              {
                question: 'Public PR or a private note?',
                options: [{ label: 'public PR' }, { label: 'private note' }],
                links: [
                  { kind: 'check', value: 'aaaa0002' },
                  { kind: 'check', value: 'aaaa0003' },
                ],
              },
            ],
          })
          .pipe(withInvocation(agentIn(thread.id, 'run-disclosure')))
        assert.strictEqual(outcome.status, 'open', 'the ask returns at once, the question still open')

        const held = yield* rowOf(kernel, root, 'aaaa0003')
        assert.deepStrictEqual(
          held.waitingQuestions.map(each => each.question),
          ['Public PR or a private note?'],
          'linked as it was asked',
        )
        assert.strictEqual(held.freed, undefined, 'an open question still holds it')
        assert.deepStrictEqual((yield* rowOf(kernel, root, 'aaaa0004')).waitingItems, ['aaaa0002'])

        yield* kernel.invoke(questionsAnswer, { id: outcome.questionId, selected: ['public PR'] }).pipe(withInvocation(alice))
        for (const id of ['aaaa0002', 'aaaa0003']) {
          const row = yield* rowOf(kernel, root, id)
          assert.deepStrictEqual(row.waitingQuestions, [], `${id} waits on nothing`)
          assert.deepStrictEqual(
            row.freed?.questions.map(each => each.answer),
            ['public PR'],
            `${id} says what freed it`,
          )
        }
        const blocked = yield* rowOf(kernel, root, 'aaaa0004')
        assert.deepStrictEqual(blocked.waitingItems, ['aaaa0002'], 'the answer does not free an item that waits on another item')
        assert.strictEqual(blocked.freed, undefined)
        assert.strictEqual((yield* rowOf(kernel, root, 'aaaa0001')).freed, undefined, 'an item that never waited is never freed')

        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(root, 'plans', 'work', 'files.md')
        yield* fs.writeFileString(file, (yield* fs.readFileString(file)).replace('- [ ] Publish the fix', '- [x] Publish the fix'))
        const released = yield* rowOf(kernel, root, 'aaaa0004')
        assert.strictEqual(released.waitingItems, undefined, 'the item it waited on is done')
        assert.deepStrictEqual(released.freed, { questions: [], items: ['aaaa0002'] }, 'and the board says which one freed it')
      }),
    ),
  )

  it.live('an open question still holds its item after 200 newer ones were answered', () =>
    withKernel((kernel, root) =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'An old decision', project: root }).pipe(withInvocation(alice))
        const ask = (question: string, links: ReadonlyArray<{ readonly kind: 'check'; readonly value: string }>) =>
          kernel
            .invoke(questionsAsk, { wait: false, questions: [{ question, options: [{ label: 'yes' }, { label: 'no' }], links }] })
            .pipe(withInvocation(agentIn(thread.id, 'run-old')))
        const old = yield* ask('Ship on Friday?', [{ kind: 'check', value: 'aaaa0001' }])
        // As many as one read of `questions.list` answers, so the open one is no longer among the newest.
        yield* Effect.forEach(
          Array.from({ length: 200 }, (_, index) => `Newer ${index}?`),
          question =>
            Effect.flatMap(ask(question, []), newer => kernel.invoke(questionsAnswer, { id: newer.questionId, selected: ['yes'] }).pipe(withInvocation(alice))),
          { discard: true },
        )

        const row = yield* rowOf(kernel, root, 'aaaa0001')
        assert.deepStrictEqual(
          row.waitingQuestions.map(each => each.id),
          [old.questionId],
          'the open question still holds it',
        )
        assert.strictEqual(row.freed, undefined, 'and nothing says it was freed')
      }),
    ),
  )
})
