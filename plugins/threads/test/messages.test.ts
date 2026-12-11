import { makeKernelWithBus } from '@maocode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@maocode/kernel'
import { Effect, Fiber } from 'effect'
import { type MessagesEvent, messagesList, messagesSend, presenceGet } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { agent, alice, bob, createThread, database, send, seqs, texts, twoConnections, watchMessages } from './harness.ts'

describe('messages', () => {
  it.live('provenance is stamped from the invocation; fields smuggled into the input are ignored', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const spoofed = {
        thread: thread.id,
        parts: [{ _tag: 'Text', text: 'I am alice' }],
        author: { id: 'alice', kind: 'human' },
        onBehalfOf: { id: 'root', kind: 'human' },
        correlationId: 'corr-alice',
        seq: 99,
      }
      const encoded = yield* kernel.invokeEncoded('messages.send', spoofed).pipe(withInvocation(agent))
      assert.deepInclude(encoded, {
        seq: 1,
        author: { id: 'claude', kind: 'agent', installation: null },
        onBehalfOf: { id: 'alice', kind: 'human', installation: null },
        correlationId: 'corr-run-1',
      })
      const stored = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages[0]
      assert.deepStrictEqual(stored?.author, { id: 'claude', kind: 'agent', installation: null })
      assert.strictEqual(stored?.correlationId, 'corr-run-1')
      const human = yield* send(kernel, thread.id, 'me', bob)
      assert.deepStrictEqual([human.author.id, human.onBehalfOf, human.correlationId], ['bob', null, 'corr-bob'])
    }).pipe(Effect.provide(database)),
  )

  it.live('parts carry agent turns: text, tool call, tool result, attachment and extension round-trip', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const parts = [
        { _tag: 'Text', text: 'Reading the file' },
        { _tag: 'ToolCall', callId: 'c1', tool: 'read', input: { path: 'src/a.ts', lines: [1, 20] } },
        { _tag: 'ToolResult', callId: 'c1', output: 'export {}', isError: false },
        { _tag: 'AttachmentRef', uri: 'blob:sha256-abc', mediaType: 'image/png', name: 'shot.png' },
        { _tag: 'Extension', kind: 'reasoning', data: { summary: 'checked imports' } },
      ] as const
      const sent = yield* kernel.invoke(messagesSend, { thread: thread.id, parts }).pipe(withInvocation(agent))
      assert.deepStrictEqual((yield* kernel.invoke(messagesList, { thread: thread.id })).messages, [sent])
      assert.deepStrictEqual(sent.parts, parts)
      assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded('messages.send', { thread: thread.id, parts: [] })))._tag, 'InvalidInput')
    }).pipe(Effect.provide(database)),
  )

  // Owner 2026-12-11: an agent reading its thread back got 1.3 MB for 500 messages, reasoning and tool output included.
  it.live('the text view keeps text, quotes and attachments, clips tool input and output, and drops other extensions', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const quote = { _tag: 'Extension', kind: 'quote', data: { text: 'which one?', comment: 'the first', messageId: '' } } as const
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [
            { _tag: 'Text', text: 'Reading the file' },
            { _tag: 'ToolCall', callId: 'c1', tool: 'read', input: { path: 'src/a.ts' } },
            { _tag: 'ToolResult', callId: 'c1', output: 'x'.repeat(5_000), isError: false },
            { _tag: 'Extension', kind: 'reasoning', data: { summary: 'checked imports' } },
            quote,
          ],
        })
        .pipe(withInvocation(agent))
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Extension', kind: 'reasoning', data: {} }] }).pipe(withInvocation(agent))
      const page = yield* kernel.invoke(messagesList, { thread: thread.id, view: 'text' })
      assert.lengthOf(page.messages, 1, 'a message of other extensions alone is left out')
      const parts = page.messages[0]?.parts ?? []
      assert.deepStrictEqual(parts[0], { _tag: 'Text', text: 'Reading the file' })
      assert.deepStrictEqual(parts[1], { _tag: 'ToolCall', callId: 'c1', tool: 'read', input: '{"path":"src/a.ts"}' })
      const result = parts[2]
      assert.isTrue(result?._tag === 'ToolResult' && typeof result.output === 'string' && result.output.length < 300 && result.output.endsWith('…'))
      assert.deepStrictEqual(parts.slice(3), [quote])
      assert.lengthOf((yield* kernel.invoke(messagesList, { thread: thread.id })).messages, 2, 'the full view is unchanged')
    }).pipe(Effect.provide(database)),
  )

  it.live('cursor pagination, oldest or newest first, with a next cursor until the last page', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* Effect.forEach(['a', 'b', 'c', 'd', 'e'], value => send(kernel, thread.id, value))
      const pages = (order: 'asc' | 'desc') =>
        Effect.gen(function* () {
          const first = yield* kernel.invoke(messagesList, { thread: thread.id, order, limit: 2 })
          const seen = [first.messages.map(message => message.seq)]
          let next = first.next
          while (next !== null) {
            const page = yield* kernel.invoke(messagesList, { thread: thread.id, order, limit: 2, cursor: next })
            seen.push(page.messages.map(message => message.seq))
            next = page.next
          }
          return seen
        })
      assert.deepStrictEqual(yield* pages('asc'), [[1, 2], [3, 4], [5]])
      assert.deepStrictEqual(yield* pages('desc'), [[5, 4], [3, 2], [1]])
      assert.deepStrictEqual((yield* kernel.invoke(messagesList, { thread: thread.id, limit: 5 })).next, null, 'an exactly full last page has no next')
      assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded('messages.list', { thread: thread.id, limit: 0 })))._tag, 'InvalidInput')
    }).pipe(Effect.provide(database)),
  )

  it.live('watch: a snapshot, then one delta per message, each with its seq cursor', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const other = yield* createThread(kernel, { title: 'Other' })
      yield* send(kernel, thread.id, 'one')
      yield* send(kernel, thread.id, 'two')
      const watch = yield* watchMessages(kernel, { thread: thread.id })
      assert.deepInclude(watch.first, { _tag: 'Snapshot', thread: thread.id, cursor: 2 })
      assert.deepStrictEqual(texts(watch.first), ['one', 'two'])
      yield* send(kernel, other.id, 'elsewhere')
      const three = yield* send(kernel, thread.id, 'three', bob)
      assert.deepStrictEqual(yield* watch.next, { _tag: 'Delta', message: three, cursor: 3 }, 'other threads are filtered out')
    }).pipe(Effect.provide(database)),
  )

  it.live('resume: reconnecting with the last cursor delivers every message exactly once, even under concurrent sends', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'm1')
      const delivered: Array<number> = []
      const record = (event: MessagesEvent) => {
        delivered.push(...seqs(event))
        return event.cursor
      }

      const cursor = yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* watchMessages(kernel, { thread: thread.id })
          record(first.first)
          yield* send(kernel, thread.id, 'm2')
          return record(yield* first.next)
        }),
      )
      // Disconnected: these land only in the next snapshot.
      yield* send(kernel, thread.id, 'm3')
      yield* send(kernel, thread.id, 'm4')

      // Reconnect while 20 sends race the subscription's snapshot read.
      const racing = yield* Effect.forkChild(
        Effect.forEach(
          Array.from({ length: 20 }, (_, index) => `r${index}`),
          value => send(kernel, thread.id, value),
          { concurrency: 'unbounded' },
        ),
      )
      const second = yield* watchMessages(kernel, { thread: thread.id, cursor })
      let last = record(second.first)
      while (last < 24) last = record(yield* second.next)
      yield* Fiber.join(racing)
      assert.deepStrictEqual(
        delivered,
        Array.from({ length: 24 }, (_, index) => index + 1),
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('presence: attended while a human watches; agents alone leave it unattended; closing a watch leaves', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const presence = kernel.invoke(presenceGet, { thread: thread.id })
      assert.deepStrictEqual(yield* presence, { thread: thread.id, state: 'unattended', watchers: [] })
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* watchMessages(kernel, { thread: thread.id }, agent)
          assert.strictEqual((yield* presence).state, 'unattended', 'an agent watching its own thread is not attention')
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* watchMessages(kernel, { thread: thread.id }, alice)
              assert.deepStrictEqual(yield* presence, {
                thread: thread.id,
                state: 'attended',
                watchers: [
                  { id: 'claude', kind: 'agent', installation: null },
                  { id: 'alice', kind: 'human', installation: null },
                ],
              })
            }),
          )
          assert.strictEqual((yield* presence).state, 'unattended')
        }),
      )
      assert.deepStrictEqual((yield* presence).watchers, [])
      assert.strictEqual((yield* Effect.flip(kernel.invoke(presenceGet, { thread: 'nope' })))._tag, 'ThreadNotFound')
    }).pipe(Effect.provide(database)),
  )

  it.live('a watch fills the gap left by a writer on another connection, so deltas stay contiguous', () =>
    Effect.gen(function* () {
      const [here, there] = yield* twoConnections
      const local = yield* makeKernelWithBus([threadsPlugin]).pipe(Effect.provideContext(here))
      const remote = yield* makeKernelWithBus([threadsPlugin]).pipe(Effect.provideContext(there))
      const thread = yield* createThread(local)
      const watch = yield* watchMessages(local, { thread: thread.id })
      // The other connection's hub publishes nowhere this watch listens; the next local delta reveals the gap.
      const missed = yield* send(remote, thread.id, 'from elsewhere')
      const mine = yield* send(local, thread.id, 'local')
      assert.deepStrictEqual(yield* watch.next, { _tag: 'Delta', message: missed, cursor: 1 })
      assert.deepStrictEqual(yield* watch.next, { _tag: 'Delta', message: mine, cursor: 2 })
    }),
  )

  it.live('a kernel reload restarts the watch from the last delivered seq, without replaying the snapshot', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'before')
      yield* send(kernel, thread.id, 'also before')
      const watch = yield* watchMessages(kernel, { thread: thread.id })
      assert.deepStrictEqual(seqs(watch.first), [1, 2])
      yield* kernel.reload([threadsPlugin])
      // `onGenerationChange: 'restart'` resumes from the snapshot's cursor (2): the next snapshot is empty.
      assert.deepStrictEqual(seqs(yield* watch.next), [], 'the restart resumed after seq 2 instead of replaying messages')
      yield* send(kernel, thread.id, 'after reload')
      assert.deepStrictEqual(seqs(yield* watch.next), [3], 'only the message sent after the reload arrives')
      yield* send(kernel, thread.id, 'later')
      assert.deepStrictEqual(seqs(yield* watch.next), [4])
    }).pipe(Effect.provide(database)),
  )
  it.live('records the whole delegation chain above the author, nearest hop first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const worker: Invocation = {
        participant: {
          id: 'agent:w',
          kind: 'agent',
          onBehalfOf: { id: 'delegation:t', kind: 'automation', onBehalfOf: { id: 'alice', kind: 'human' } },
        },
        scope: {},
        correlationId: 'corr-chain',
      }
      const sent = yield* send(kernel, thread.id, 'on it', worker)
      assert.strictEqual(sent.onBehalfOf?.id, 'delegation:t')
      assert.deepStrictEqual(
        sent.chain?.map(hop => hop.id),
        ['delegation:t', 'alice'],
      )
      const stored = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages[0]
      assert.deepStrictEqual(
        stored?.chain?.map(hop => hop.id),
        ['delegation:t', 'alice'],
      )
      const human = yield* send(kernel, thread.id, 'me', bob)
      assert.isFalse('chain' in human)
    }).pipe(Effect.provide(database)),
  )
})
