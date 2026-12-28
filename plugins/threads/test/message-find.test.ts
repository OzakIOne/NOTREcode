import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { Deferred, Effect, Fiber, type Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type MessagePart, messagesFind, messagesList, messagesSend, threadsFork } from '../src/contracts.ts'
import { entries } from '../src/exposures.ts'
import { agentRedactionPlugin, threadsPlugin } from '../src/index.ts'
import { MessageFind } from '../src/message-find.ts'
import { makeStore, type ThreadsStore } from '../src/store.ts'
import { agent, alice, createThread, database, send, text } from './harness.ts'

const find = (kernel: KernelShape, input: typeof messagesFind.input.Type) => kernel.invoke(messagesFind, input)

const sendParts = (kernel: KernelShape, thread: string, parts: ReadonlyArray<MessagePart>) =>
  kernel.invoke(messagesSend, { thread, parts }).pipe(withInvocation(agent))

/** The background command's own writer, the only author whose redacted text is searched by its stored words. */
const background: Invocation = { participant: { id: 'agent-loop', kind: 'service' }, scope: {}, correlationId: 'background-command-find' }

const call = (callId: string, tool: string, input: Schema.Json): MessagePart => ({ _tag: 'ToolCall', callId, tool, input })
const result = (callId: string, output: Schema.Json): MessagePart => ({ _tag: 'ToolResult', callId, output, isError: false })

const found = (answer: { readonly found: ReadonlyArray<{ readonly seq: number; readonly callId: string; readonly count: number }> }) =>
  answer.found.map(each => [each.seq, each.callId, each.count])

const printed = (toolsHidden: boolean) => {
  const entry = entries.find(each => each._tag === 'Tool' && each.operation === 'messages.find')
  if (entry?._tag !== 'Tool' || entry.render === undefined) return assert.fail('messages.find has no rendering')
  const output = { found: [{ id: 'm1', seq: 3, callId: '', count: 2 }], newest: 3, searchedTo: null, toolsHidden }
  return (renderOutput({ spec: entry.render, output })?.lines ?? []).map(line => line.text)
}

describe('messages.find', () => {
  it('prints that tool calls are hidden only when they are', () => {
    assert.deepStrictEqual(printed(false), ['#3\tm1\t2 match(es)'])
    assert.deepStrictEqual(printed(true), ['#3\tm1\t2 match(es)', 'tool calls hidden: you may not approve them'])
  })

  it.live('finds any part of a word, counts every occurrence in one message and lists newest first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'prefix destneedler suffix')
      yield* send(kernel, thread.id, 'banana bandana aaaa')
      yield* send(kernel, thread.id, 'needle again')

      const part = yield* find(kernel, { thread: thread.id, query: 'needle', kinds: ['user', 'agent'] })
      assert.deepStrictEqual(found(part), [
        [3, '', 1],
        [1, '', 1],
      ])
      assert.strictEqual(part.newest, 3)
      assert.isNull(part.searchedTo)
      assert.isFalse(part.toolsHidden)

      const counted = yield* find(kernel, { thread: thread.id, query: 'an', kinds: ['user', 'agent'] })
      assert.deepStrictEqual(found(counted), [[2, '', 4]], 'four non-overlapping occurrences in one message')
      const doubled = yield* find(kernel, { thread: thread.id, query: 'aa', kinds: ['user', 'agent'] })
      assert.deepStrictEqual(found(doubled), [[2, '', 2]], 'not overlapping')
    }).pipe(Effect.provide(database)),
  )

  it.live('before goes on from searchedTo without gap or repeat, after reads only newer messages', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* Effect.forEach([1, 2, 3, 4, 5], index => send(kernel, thread.id, `needle ${index}`), { discard: true })
      const store = makeStore({ sql: yield* SqlClient.SqlClient })

      const first = yield* MessageFind.run({
        store,
        input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent'] },
        bounds: { maxTextMessages: 2 },
      })
      assert.deepStrictEqual(found(first), [
        [5, '', 1],
        [4, '', 1],
      ])
      assert.strictEqual(first.searchedTo, 4, 'before: 4 goes on below it')

      const second = yield* MessageFind.run({
        store,
        input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent'], before: first.searchedTo ?? 0 },
        bounds: { maxTextMessages: 2 },
      })
      assert.deepStrictEqual(found(second), [
        [3, '', 1],
        [2, '', 1],
      ])
      assert.strictEqual(second.searchedTo, 2)

      const third = yield* MessageFind.run({
        store,
        input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent'], before: second.searchedTo ?? 0 },
        bounds: { maxTextMessages: 2 },
      })
      assert.deepStrictEqual(found(third), [[1, '', 1]])
      assert.isNull(third.searchedTo, 'everything older was searched')

      const after = yield* find(kernel, { thread: thread.id, query: 'needle', kinds: ['user', 'agent'], after: 3 })
      assert.deepStrictEqual(found(after), [
        [5, '', 1],
        [4, '', 1],
      ])
      assert.isNull(after.searchedTo)
    }).pipe(Effect.provide(database)),
  )

  it.live('ends once the answer holds 500 occurrences, the message that passed it whole', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'x')
      yield* send(kernel, thread.id, 'x'.repeat(600))

      const answer = yield* find(kernel, { thread: thread.id, query: 'x', kinds: ['user', 'agent'] })
      assert.deepStrictEqual(found(answer), [[2, '', 600]], 'the whole message counts, never cut at 500')
      assert.strictEqual(answer.searchedTo, 2, 'older messages wait for the next slice')

      const older = yield* find(kernel, { thread: thread.id, query: 'x', kinds: ['user', 'agent'], before: 2 })
      assert.deepStrictEqual(found(older), [[1, '', 1]])
      assert.isNull(older.searchedTo)
    }).pipe(Effect.provide(database)),
  )

  it.live('stops at the text bound, and before continues from the last message it searched', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* Effect.forEach([1, 2, 3, 4], index => send(kernel, thread.id, `needle ${index}`), { discard: true })
      const store = makeStore({ sql: yield* SqlClient.SqlClient })

      const first = yield* MessageFind.run({
        store,
        input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent'] },
        bounds: { maxTextMessages: 2 },
      })
      assert.deepStrictEqual(found(first), [
        [4, '', 1],
        [3, '', 1],
      ])
      assert.strictEqual(first.searchedTo, 3)
      const second = yield* MessageFind.run({
        store,
        input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent'], before: 3 },
        bounds: { maxTextMessages: 2 },
      })
      assert.deepStrictEqual(found(second), [
        [2, '', 1],
        [1, '', 1],
      ])
      assert.isNull(second.searchedTo, 'the bound landed on the oldest message')
    }).pipe(Effect.provide(database)),
  )

  it.live('with asRedacted stops at the text bound and an older text message sets searchedTo', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8, 9], index => send(kernel, thread.id, `row ${index}`), { discard: true })
      yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'storedhiddenword', redacted: 'shownword' }] })
        .pipe(withInvocation(background))
      const store = makeStore({ sql: yield* SqlClient.SqlClient })
      const run = (query: string, asRedacted: boolean) =>
        MessageFind.run({
          store,
          input: { thread: thread.id, query, kinds: ['user', 'agent'], ...(asRedacted ? { asRedacted: true } : {}) },
          bounds: { textPage: 2, maxTextMessages: 4 },
        })

      const nowhere = yield* run('nowhereword', true)
      assert.deepStrictEqual(nowhere.found, [])
      assert.strictEqual(nowhere.newest, 10)
      assert.strictEqual(nowhere.searchedTo, 7, 'the 4th newest seq, with older text messages below it')
      assert.deepStrictEqual(nowhere, yield* run('nowhereword', false))
      const hidden = yield* run('storedhiddenword', true)
      assert.deepStrictEqual(hidden, nowhere, 'a word only in a part\u2019s stored text answers as one nowhere in the thread')
      assert.deepStrictEqual(found(yield* run('storedhiddenword', false)), [[10, '', 1]])
    }).pipe(Effect.provide(database)),
  )

  it.live('treats %, _ and \\ literally instead of as LIKE wildcards', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, '100% done')
      yield* send(kernel, thread.id, 'a_b')
      yield* send(kernel, thread.id, 'back\\slash')

      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: '%', kinds: ['user', 'agent'] })), [[1, '', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: '_', kinds: ['user', 'agent'] })), [[2, '', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: '\\', kinds: ['user', 'agent'] })), [[3, '', 1]])
    }).pipe(Effect.provide(database)),
  )

  it.live('matches a non-ASCII needle without regard to case, as toLowerCase does', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'café ÉCOLE école')

      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'é', kinds: ['user', 'agent'] })), [[1, '', 3]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'É', kinds: ['user', 'agent'] })), [[1, '', 3]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'école', kinds: ['user', 'agent'] })), [[1, '', 2]])
    }).pipe(Effect.provide(database)),
  )

  it.live('splits kinds: user is human, everything else is agent, and tools are their own', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'word from a person', alice)
      yield* send(kernel, thread.id, 'word from an agent', agent)
      const tool = yield* sendParts(kernel, thread.id, [call('c1', 'shell', { command: 'say word' })])

      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'word', kinds: ['user'] })), [[1, '', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'word', kinds: ['agent'] })), [[2, '', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'word', kinds: ['tools'] })), [[3, 'c1', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'word', kinds: ['user', 'tools'] })), [
        [3, 'c1', 1],
        [1, '', 1],
      ])
      const answer = yield* find(kernel, { thread: thread.id, query: 'word', kinds: ['tools'] })
      assert.strictEqual(answer.found[0]?.id, tool.id)
    }).pipe(Effect.provide(database)),
  )

  it.live('counts tool calls and results separately, each with its callId', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const sent = yield* sendParts(kernel, thread.id, [
        text('needle own'),
        call('c1', 'shell', { command: 'needle' }),
        result('c1', { stdout: 'needle needle' }),
        call('c2', 'noop', { text: 'needle' }),
      ])

      const onlyTools = yield* find(kernel, { thread: thread.id, query: 'needle', kinds: ['tools'] })
      assert.deepStrictEqual(found(onlyTools), [
        [1, 'c1', 1],
        [1, 'c1', 2],
        [1, 'c2', 1],
      ])
      assert.isTrue(onlyTools.found.every(hit => hit.id === sent.id))

      const all = yield* find(kernel, { thread: thread.id, query: 'needle', kinds: ['user', 'agent', 'tools'] })
      assert.deepStrictEqual(
        all.found.map(hit => [hit.callId, hit.count]),
        [
          ['', 1],
          ['c1', 1],
          ['c1', 2],
          ['c2', 1],
        ],
      )
      assert.isNull(all.searchedTo)
    }).pipe(Effect.provide(database)),
  )

  it.live('text and tools together answer one searchedTo and drop what lies older than it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'needle text', alice)
      yield* sendParts(kernel, thread.id, [text('needle answer'), call('c1', 'shell', { command: 'needle' })])
      const store = makeStore({ sql: yield* SqlClient.SqlClient })

      const whole = yield* MessageFind.run({
        store,
        input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent', 'tools'] },
      })
      assert.deepStrictEqual(found(whole), [
        [2, '', 1],
        [2, 'c1', 1],
        [1, '', 1],
      ])
      assert.isNull(whole.searchedTo)

      const other = yield* createThread(kernel)
      yield* send(kernel, other.id, 'needle text', alice)
      yield* sendParts(kernel, other.id, [call('c1', 'shell', { command: 'needle' })])
      yield* sendParts(kernel, other.id, [call('c2', 'shell', { command: 'needle' })])
      const partial = yield* MessageFind.run({
        store,
        input: { thread: other.id, query: 'needle', kinds: ['user', 'agent', 'tools'] },
        bounds: { toolBytes: 1, toolBatch: 1 },
      })
      assert.strictEqual(partial.searchedTo, 3, 'the tool walk stopped at its budget, the newer stop wins')
      assert.deepStrictEqual(found(partial), [[3, 'c2', 1]], 'nothing older than the stop is returned')
    }).pipe(Effect.provide(database)),
  )

  it.live('a fork finds its source messages under the ids the fork shows', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const source = yield* createThread(kernel, { title: 'Source' })
      yield* send(kernel, source.id, 'needle one', alice)
      yield* sendParts(kernel, source.id, [text('tool needle'), call('c1', 'shell', { command: 'needle' })])
      const fork = yield* kernel.invoke(threadsFork, { threadId: source.id })
      yield* send(kernel, fork.id, 'needle own', alice)
      const ids = new Map((yield* kernel.invoke(messagesList, { thread: fork.id })).messages.map(message => [message.seq, message.id]))

      const answer = yield* find(kernel, { thread: fork.id, query: 'needle', kinds: ['user', 'agent', 'tools'] })
      assert.deepStrictEqual(found(answer), [
        [3, '', 1],
        [2, '', 1],
        [2, 'c1', 1],
        [1, '', 1],
      ])
      assert.isTrue(
        answer.found.every(hit => hit.id === ids.get(hit.seq)),
        'each hit names the message as this fork shows it',
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('refuses an unknown thread as the other reads do', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const error = yield* Effect.flip(find(kernel, { thread: 'no-such-thread', query: 'x', kinds: ['user'] }))
      assert.strictEqual(error._tag, 'ThreadNotFound')
    }).pipe(Effect.provide(database)),
  )

  it.live('finds the words a reader is shown with asRedacted, and the stored words without it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [{ _tag: 'Text', text: 'originalword in the words stored', redacted: 'shownword in the words shown' }],
        })
        .pipe(withInvocation(background))

      const shown = yield* find(kernel, { thread: thread.id, query: 'shownword', kinds: ['user', 'agent'], asRedacted: true })
      assert.deepStrictEqual(found(shown), [[1, '', 1]])
      const hidden = yield* find(kernel, { thread: thread.id, query: 'originalword', kinds: ['user', 'agent'], asRedacted: true })
      const nowhere = yield* find(kernel, { thread: thread.id, query: 'nowhereword', kinds: ['user', 'agent'], asRedacted: true })
      assert.deepStrictEqual(hidden, nowhere)
      assert.deepStrictEqual(hidden.found, [])

      const stored = yield* find(kernel, { thread: thread.id, query: 'originalword', kinds: ['user', 'agent'] })
      assert.deepStrictEqual(found(stored), [[1, '', 1]])
      assert.deepStrictEqual((yield* find(kernel, { thread: thread.id, query: 'shownword', kinds: ['user', 'agent'] })).found, [])
    }).pipe(Effect.provide(database)),
  )

  it.live('the owner finds a background command\u2019s stored words with a pattern and without one, a reader only the shown words', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [{ _tag: 'Text', text: 'stopped a background command: pnpm café harbour.', redacted: 'stopped a background command.' }],
        })
        .pipe(withInvocation(background))

      // An ASCII needle takes the pattern branch; `café` is not ASCII and takes the one that reads the text itself.
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'harbour', kinds: ['user', 'agent'] })), [[1, '', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'café', kinds: ['user', 'agent'] })), [[1, '', 1]])
      assert.deepStrictEqual(found(yield* find(kernel, { thread: thread.id, query: 'stopped', kinds: ['user', 'agent'] })), [[1, '', 1]])

      const reader = (query: string) => find(kernel, { thread: thread.id, query, kinds: ['user', 'agent'], asRedacted: true })
      assert.deepStrictEqual(found(yield* reader('stopped')), [[1, '', 1]])
      assert.deepStrictEqual(found(yield* reader('harbour')), [])
      assert.deepStrictEqual(found(yield* reader('café')), [])
    }).pipe(Effect.provide(database)),
  )

  it.live('refuses an agent caller, whose view of the text is redacted', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, agentRedactionPlugin()])
      const thread = yield* createThread(kernel)
      const secret = 'sk-PLANTED-0123456789abcdef'
      yield* send(kernel, thread.id, `token ${secret} here`, alice)

      const visible = yield* find(kernel, { thread: thread.id, query: 'PLANTED', kinds: ['user', 'agent'] })
      assert.deepStrictEqual(found(visible), [[1, '', 1]], 'a person finds the stored text')
      const refused = yield* Effect.flip(find(kernel, { thread: thread.id, query: 'PLANTED', kinds: ['user', 'agent'] }).pipe(withInvocation(agent)))
      assert.strictEqual(refused._tag, 'ThreadsStorageFailure')
      assert.include(refused.message, 'redacted')
    }).pipe(Effect.provide(database)),
  )

  it.live('an interrupted call stops at the next page boundary', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* Effect.forEach([1, 2, 3, 4], index => send(kernel, thread.id, `needle ${index}`), { discard: true })
      const store = makeStore({ sql: yield* SqlClient.SqlClient })
      let pages = 0
      const firstPage = yield* Deferred.make<void>()
      const watched: ThreadsStore = {
        ...store,
        findMessages: input =>
          Effect.gen(function* () {
            pages += 1
            const rows = yield* store.findMessages(input)
            if (pages === 1) yield* Deferred.succeed(firstPage, undefined)

            return rows
          }),
      }
      const fiber = yield* Effect.forkChild(
        MessageFind.run({
          store: watched,
          input: { thread: thread.id, query: 'needle', kinds: ['user', 'agent'] },
          bounds: { textPage: 1 },
        }),
      )
      yield* Deferred.await(firstPage)
      yield* Fiber.interrupt(fiber)
      assert.strictEqual(pages, 1, 'no second page statement started after the interrupt')
    }).pipe(Effect.provide(database)),
  )
})
