import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runsList } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { chatBridgeBind } from '../src/index.ts'
import { messagesOf, session as sessionWith, textOf } from './harness.ts'

const session: <A, E>(use: Parameters<typeof sessionWith<A, E>>[1]) => ReturnType<typeof sessionWith<A, E>> = use =>
  sessionWith({ retryDelay: '20 millis' }, use)

const timeout = 20_000

describe('chat bridge outbox', () => {
  it.live(
    'a message the server was posting when it stopped is never posted a second time when it starts again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-chat-outbox-' }), 'home')
        // First process: the platform takes the message and the server stops before it settles the row.
        const first = yield* sessionWith({ home, retryDelay: '20 millis' }, ({ kernel, chat }) =>
          Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
            yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
            yield* chat.nextPost
            yield* chat.stallNextPosts(1)
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'fix it please' }] })
            const taken = yield* chat.nextPost
            assert.include(taken.text, 'fix it please')

            return { thread: thread.id, posts: chat.posts.map(post => post.text) }
          }),
        )
        // Second process on the same database: the row it left is not posted again; the next message is, and it is the
        // one the platform hears next.
        const second = yield* sessionWith({ home, retryDelay: '20 millis' }, ({ kernel, chat }) =>
          Effect.gen(function* () {
            yield* kernel.invoke(messagesSend, { thread: first.thread, parts: [{ _tag: 'Text', text: 'after the restart' }] })
            const next = yield* chat.nextPost
            assert.include(next.text, 'after the restart', 'the message left behind by the stopped server is not posted again')

            return chat.posts.map(post => post.text)
          }),
        )
        const received = [...first.posts, ...second].filter(text => text.includes('fix it please'))
        assert.lengthOf(received, 1, 'the platform received the message exactly once')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a failed post is retried with backoff and delivered once, without rerunning anything that wrote the message',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          yield* chat.nextPost
          yield* chat.failNextPosts(2)
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'fix it please' }] })
          const delivered = yield* chat.nextPost
          assert.include(delivered.text, 'fix it please')
          assert.strictEqual(chat.failedPosts(), 2, 'the platform refused twice before accepting the retried post')
          assert.lengthOf(chat.posts, 2, 'the header and the one delivered message: no duplicate post')
          const landed = yield* messagesOf(kernel, thread.id)
          assert.deepStrictEqual(landed.map(textOf), ['fix it please'], 'the message that produced the delivery stays a single message')
          const runs = yield* kernel.invoke(runsList, { threadId: thread.id, kind: 'agent.turn' })
          assert.strictEqual(runs.length, 0, 'the retry ran no turn')
        }),
      ),
    timeout,
  )

  it.live(
    'a message queued while the platform was failing is posted once it accepts, and still only once',
    () =>
      session(({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix the parser' })
          yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
          yield* chat.nextPost
          yield* chat.failNextPosts(1)
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'one' }] })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'two' }] })
          const first = yield* chat.nextPost
          const second = yield* chat.nextPost
          assert.deepStrictEqual([first.text.includes('one'), second.text.includes('two')], [true, true], 'posts keep the order the messages were written')
          assert.strictEqual(chat.failedPosts(), 1)
        }),
      ),
    timeout,
  )
})
