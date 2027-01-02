import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type GivenAnswer, QuestionAnswers } from '@notrecode/agent-loop/question-answers'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { makeThreadsPlugin, threadsPlugin } from '@notrecode/threads'
import { type MessagePart, messagesSend, threadsCreate, threadsTurns } from '@notrecode/threads/contracts'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { workstreamAsksCapture, workstreamLink, workstreamThread } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.capture` without `messages` reads the thread itself, against the real threads plugin: the words and
 * the comments a person sent, never an agent's mail or the passage they quoted, and whether each message was answered.
 */

const database = temporaryDatabase('capture-thread.db')
const alice = human('alice')
const agent: Invocation = {
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: {},
  correlationId: 'corr-run',
}
/** Works out one of the team's tasks: unless it runs another agent, this order opens a subagent's thread and posts its brief. */
const brief = 'Read plans/30 and say what you would build first'
const coordinator: Invocation = {
  participant: { id: 'delegation:lead', kind: 'automation', onBehalfOf: { id: 'claude', kind: 'agent' } },
  scope: {},
  correlationId: 'corr-lead',
}
const asks = ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', ''].join('\n')
const said = (text: string): MessagePart => ({ _tag: 'Text', text })

const given = (answer: Partial<GivenAnswer> & Pick<GivenAnswer, 'question' | 'selected'>): GivenAnswer => ({
  questionId: 'invented-question',
  custom: null,
  how: 'answered',
  ...answer,
})
/** What the asking thread gets when a person answers cards: the answers as data, and the text its agent reads. */
const answersMessage = (answers: ReadonlyArray<GivenAnswer>): ReadonlyArray<MessagePart> => [
  { _tag: 'Extension', kind: QuestionAnswers.partKind, data: { answers: answers.map(answer => ({ ...answer })) } },
  said(QuestionAnswers.text(answers)),
]

/** After one message of a person, thousands of an agent's, so the thread's older messages are not worked out at its first read. */
const longAnswer = (thread: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`WITH RECURSIVE n(seq) AS (SELECT 2 UNION ALL SELECT seq + 1 FROM n WHERE seq < 3000)
      INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
      SELECT ${thread} || '-m' || seq, ${thread}, seq, json_array(json_object('_tag', 'Text', 'text', 'Working')),
        ${JSON.stringify({ id: 'claude', kind: 'agent', installation: null })}, NULL, NULL, 'c' || seq, seq FROM n`
  })

const makeSetup = (threads: typeof threadsPlugin) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const file = path.join(root, 'plans', 'work', 'asks.md')
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, asks)
    const kernel = yield* makeKernelWithBus([threads, workstreamPlugin()])
    const thread = yield* kernel.invoke(threadsCreate, { title: 'Asks' }).pipe(withInvocation(alice))
    const post = (parts: ReadonlyArray<MessagePart>, as: Invocation) => kernel.invoke(messagesSend, { thread: thread.id, parts }).pipe(withInvocation(as))

    return { kernel, root, file, thread: thread.id, post }
  })
const setup = makeSetup(threadsPlugin)

describe('the thread a link names', () => {
  it.effect('is kept by its whole id when a short one is given, and refused when no thread has the name', () =>
    Effect.gen(function* () {
      const { kernel, root, file, thread } = yield* setup
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(file, `${asks}- [ ] Rename the save button ^aaaa0001\n`)
      const short = thread.slice(0, 8)
      const folder = `thread-${thread}`
      const words = [{ text: 'Move the search box to the top', seq: 1 }]

      const linked = yield* kernel.invoke(workstreamLink, { threadId: short, root, nodes: ['aaaa0001'] })
      assert.strictEqual(linked.threadId, thread)
      const captured = yield* kernel.invoke(workstreamAsksCapture, { thread: short, root, messages: words, apply: true })
      assert.strictEqual(captured.linked.length, 1)
      const work = yield* kernel.invoke(workstreamThread, { threadId: thread })
      assert.deepStrictEqual(
        work.nodes.map(node => node.id),
        ['aaaa0001', ...captured.linked],
      )

      const before = yield* fs.readFileString(file)
      const link = yield* Effect.flip(kernel.invoke(workstreamLink, { threadId: folder, root, nodes: ['aaaa0001'] }))
      const capture = yield* Effect.flip(
        kernel.invoke(workstreamAsksCapture, { thread: folder, root, messages: [{ text: 'Hide the sidebar on a phone', seq: 2 }], apply: true }),
      )
      assert.deepStrictEqual([link._tag, capture._tag], ['WorkstreamFailure', 'WorkstreamFailure'])
      assert.strictEqual(yield* fs.readFileString(file), before)
      assert.deepStrictEqual((yield* kernel.invoke(workstreamThread, { threadId: folder })).nodes, [])
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer), Effect.scoped),
  )
})

describe('workstream.asks.capture from a thread', () => {
  it.effect('records the newest message of a person in one call from inside the thread', () =>
    Effect.gen(function* () {
      const { kernel, root, file, thread, post } = yield* setup
      yield* post([said('Rename the save button to Keep')], alice)
      yield* post([said('Renamed it.')], agent)
      const newest = yield* post(
        [
          said('Show the landing queue in the sidebar'),
          { _tag: 'Text', audience: 'agent', text: 'Context a plugin added for the agent' },
          { _tag: 'Extension', kind: 'quote', data: { text: 'The passage they selected', comment: 'This border is too heavy', messageId: '' } },
        ],
        alice,
      )
      yield* post([said('Please review my change when you can')], { ...agent, participant: { id: 'lead', kind: 'mcp' } })

      const view = yield* kernel.invoke(workstreamAsksCapture, { root, apply: true }).pipe(withInvocation({ ...agent, scope: { thread } }))
      assert.strictEqual(view.proposed[0]?.reason, 'Context: The passage they selected')
      const seen = `#${String(newest.seq)}`
      assert.deepStrictEqual(
        view.proposed.map(proposal => [proposal.text, proposal.seen]),
        [
          ['This border is too heavy', seen],
          ['Show the landing queue in the sidebar', seen],
        ],
      )
      assert.strictEqual(view.written.length, 2)
      const fs = yield* FileSystem.FileSystem
      assert.include(yield* fs.readFileString(file), 'Show the landing queue in the sidebar')
      assert.deepStrictEqual([...view.linked].sort(), view.written.map(entry => entry.id).sort(), 'the calling thread works on them')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('keeps a short yes to a proposal as an ask, with the last words of the answer it accepts', () =>
    Effect.gen(function* () {
      const { kernel, root, thread, post } = yield* setup
      const first = yield* post([said('Why does the export take so long?')], alice)
      yield* post([said('I will look at the export first.')], agent)
      yield* post([said('The export reads every file twice; caching the first read would halve it.')], agent)
      yield* post([said('do that for me')], alice)

      const expected = [['do that for me', 'Context: The export reads every file twice; caching the first read would halve it.']]
      const newest = yield* kernel.invoke(workstreamAsksCapture, { root, thread }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        newest.proposed.map(proposal => [proposal.text, proposal.reason]),
        expected,
      )
      const later = yield* kernel.invoke(workstreamAsksCapture, { root, thread, cursor: first.seq }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        later.proposed.map(proposal => [proposal.text, proposal.reason]),
        expected,
        'a read after a cursor knows the answer too',
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('takes no ask from the questions an answers message repeats, only from the words the person added', () =>
    Effect.gen(function* () {
      const { kernel, root, file, thread, post } = yield* setup
      const answers = [
        given({ question: 'The export page can get a second column. Two readers liked it. Should it land?', selected: ['Land it'] }),
        given({ question: 'How long should a backup stay?', selected: ['Thirty days'], custom: 'Show the size of every backup in the list too' }),
        given({ question: 'May the old logs go?', selected: [], custom: 'yes' }),
      ]
      const sent = yield* post(answersMessage(answers), alice)
      const view = yield* kernel.invoke(workstreamAsksCapture, { root, thread, apply: true }).pipe(withInvocation(alice))
      const words = ['Show the size of every backup in the list too', `#${String(sent.seq)}`, 'Context: How long should a backup stay?']
      assert.deepStrictEqual(
        view.proposed.map(proposal => [proposal.text, proposal.seen, proposal.reason]),
        [words],
      )
      const fs = yield* FileSystem.FileSystem
      assert.notInclude(yield* fs.readFileString(file), 'Two readers liked it')

      const passed = yield* kernel
        .invoke(workstreamAsksCapture, { root, messages: [{ seq: 90, text: QuestionAnswers.text(answers) }] })
        .pipe(withInvocation(alice))
      assert.deepStrictEqual(
        passed.proposed.map(proposal => proposal.text),
        [words[0]],
        'the same message passed by hand gives the same',
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('takes no ask from one answered card, however many sentences its question has', () =>
    Effect.gen(function* () {
      const { kernel, root, thread, post } = yield* setup
      const question =
        'Some backups are removed on purpose: you delete one, or the disk is full. May the nightly job make them again? Today it does so without asking. With "ask me first" you get a card that says which one. Backups after a crash need no card. Nothing changes until you answer.'
      const answers = [given({ question, header: 'Removed backups', selected: ['Leave it as it is'] })]
      yield* post(answersMessage(answers), alice)
      const read = yield* kernel.invoke(workstreamAsksCapture, { root, thread, apply: true }).pipe(withInvocation(alice))
      const text = QuestionAnswers.text(answers)
      assert.isTrue(text.startsWith('[answer] Question invented-question (“Some backups'))
      const passed = yield* kernel.invoke(workstreamAsksCapture, { root, messages: [{ seq: 90, text }], apply: true }).pipe(withInvocation(alice))
      assert.deepStrictEqual([read.proposed, read.written, passed.proposed, passed.written], [[], [], [], []])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('reads every message after the cursor and says which were answered', () =>
    Effect.gen(function* () {
      const { kernel, root, thread, post } = yield* setup
      const first = yield* post([said('Rename the save button to Keep')], alice)
      const second = yield* post([said('Make the thread list denser')], alice)
      yield* post([said('The list is denser now.')], agent)
      const third = yield* post([said('Add a filter for archived threads')], alice)

      const view = yield* kernel.invoke(workstreamAsksCapture, { root, thread, cursor: first.seq }).pipe(withInvocation(alice))
      assert.strictEqual(view.applied, false)
      assert.deepStrictEqual(
        view.read?.messages.map(message => [message.seq, message.answered]),
        [
          [second.seq, true],
          [third.seq, false],
        ],
      )
      assert.strictEqual(view.read?.more, 0)
      assert.deepStrictEqual(
        view.proposed.map(proposal => proposal.text),
        ['Make the thread list denser', 'Add a filter for archived threads'],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('links the asks to the thread it read, not to the thread that called', () =>
    Effect.gen(function* () {
      const { kernel, root, thread, post } = yield* setup
      yield* post([said('Add a filter for archived threads')], alice)
      const caller = yield* kernel.invoke(threadsCreate, { title: 'Triage' }).pipe(withInvocation(alice))
      const capture = kernel.invoke(workstreamAsksCapture, { root, thread, apply: true }).pipe(withInvocation({ ...agent, scope: { thread: caller.id } }))
      const nodesOf = (threadId: string) => Effect.map(kernel.invoke(workstreamThread, { threadId }), view => view.nodes.map(node => node.id))

      const first = yield* capture
      const ids = first.written.map(entry => entry.id)
      assert.strictEqual(ids.length, 1)
      assert.deepStrictEqual(first.linked, ids)
      assert.strictEqual(first.read?.thread, thread)
      assert.deepStrictEqual(yield* nodesOf(thread), ids)
      assert.deepStrictEqual(yield* nodesOf(caller.id), [])

      const again = yield* capture
      assert.deepStrictEqual([again.written, again.linked, again.read?.thread], [[], [], thread], 'a second read adds nothing and still says what it read')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  // Real time: the filling and the next try take turns.
  it.live('waits for a long thread that is still worked out, instead of finding nothing', () =>
    Effect.gen(function* () {
      const { kernel, root, thread, post } = yield* makeSetup(makeThreadsPlugin({ turnFill: { pause: 0, calm: 0, resumeAfter: 0 } }))
      yield* post([said('Show the landing queue in the sidebar')], alice)
      yield* longAnswer(thread)
      const view = yield* kernel.invoke(workstreamAsksCapture, { root, thread }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        view.read?.messages.map(message => [message.seq, message.answered]),
        [[1, true]],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('says that older messages are still being added when that takes too long', () =>
    Effect.gen(function* () {
      const { kernel, root, thread, post } = yield* makeSetup(makeThreadsPlugin({ turnFill: { pause: '1 hour', calm: 0, resumeAfter: '1 hour' } }))
      yield* post([said('Show the landing queue in the sidebar')], alice)
      yield* longAnswer(thread)
      const asked = yield* Effect.forkChild(Effect.flip(kernel.invoke(workstreamAsksCapture, { root, thread }).pipe(withInvocation(alice))))
      while (asked.pollUnsafe() === undefined) {
        yield* TestClock.adjust('500 millis')
        yield* Effect.yieldNow
      }
      assert.include(String((yield* Fiber.join(asked)).message), 'still being added')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )

  it.effect('names the way out when no thread can be read', () =>
    Effect.gen(function* () {
      const { kernel, root } = yield* setup
      const outside = yield* Effect.flip(kernel.invoke(workstreamAsksCapture, { root }).pipe(withInvocation(alice)))
      assert.include(String(outside.message), 'no thread given')
      const unknown = yield* Effect.flip(kernel.invoke(workstreamAsksCapture, { root, thread: 'missing' }).pipe(withInvocation(alice)))
      assert.include(String(unknown.message), 'no thread is named missing')
      assert.include(JSON.stringify(unknown), 'notre threads list')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )
})

/**
 * `agent.delegate` opens a subagent's thread with the coordinator's brief: the message it posts carries an agent's author
 * (`automation`, on the coordinator's behalf, or the coordinator's own `agent`), never a person's, so the turns of the
 * thread open none on it and no ask can come of it. What an agent alone wrote there leaves a capture with nothing to read,
 * and it says so rather than answering an empty capture.
 */
describe('a thread only an agent wrote in', () => {
  it.effect('captures nothing from the brief that opened it, and says that a capture takes a person’s words', () =>
    Effect.gen(function* () {
      const { kernel, root, file, thread, post } = yield* setup
      yield* post([said(brief)], coordinator)
      yield* post([said('I read it: the export reads every file twice.')], agent)

      const turns = yield* kernel.invoke(threadsTurns, { thread })
      assert.deepStrictEqual(
        turns.turns.map(turn => turn.label),
        [],
        'the brief of a subagent opens no turn',
      )
      const refused = yield* Effect.flip(kernel.invoke(workstreamAsksCapture, { root, thread, apply: true }).pipe(withInvocation(agent)))
      assert.include(String(refused.message), thread)
      assert.include(String(refused.hint), 'messages')
      const untouched = yield* (yield* FileSystem.FileSystem).readFileString(file)
      assert.notInclude(untouched, 'every file twice')
      assert.notInclude(untouched, 'say what you would build')

      // The person's own words that came later are the only ones a capture takes.
      yield* post([said('Rename the save button to Keep')], alice)
      const view = yield* kernel.invoke(workstreamAsksCapture, { root, thread, apply: true }).pipe(withInvocation(agent))
      assert.deepStrictEqual(
        view.proposed.map(proposal => proposal.text),
        ['Rename the save button to Keep'],
      )
      assert.strictEqual(view.read?.messages.length, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(database)),
  )
})
