import { assert, describe, it } from '@effect/vitest'
import { messagesList, messagesSend, messagesWatch, threadsCreate, threadsGet } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, Schema, Stream } from 'effect'
import { buildCli, client, installation, platform, serve } from './support/installation.ts'

describe('criterion 7: two users and a remote agent in the same thread', () => {
  it.live(
    'alice, bob and an agent connect to one `mao serve`; each post carries the token-derived author, and alice sees the others live',
    () =>
      Effect.gen(function* () {
        const cli = yield* buildCli
        const where = yield* installation()
        yield* where.writeConfig({
          server: {
            tokens: [
              { token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } },
              { token: 'secret:BOB', participant: { id: 'bob', kind: 'human' } },
              { token: 'secret:REVIEWER', participant: { id: 'reviewer', kind: 'agent' } },
            ],
          },
        })
        const served = yield* serve(cli, where, {
          NOTRECODE_SECRET_ALICE: 'alice-token',
          NOTRECODE_SECRET_BOB: 'bob-token',
          NOTRECODE_SECRET_REVIEWER: 'reviewer-token',
        })
        const alice = yield* client(served.wsUrl, 'alice-token')
        const bob = yield* client(served.wsUrl, 'bob-token')
        const reviewer = yield* client(served.wsUrl, 'reviewer-token')
        assert.deepStrictEqual(
          [alice.participant.id, bob.participant.id, reviewer.participant.id, reviewer.participant.kind],
          ['alice', 'bob', 'reviewer', 'agent'],
        )

        const thread = yield* alice.invoke(threadsCreate, { title: 'pairing on the login bug' })
        assert.strictEqual((yield* bob.invoke(threadsGet, { thread: thread.id })).createdBy.id, 'alice')

        // Alice keeps the thread open; the live feed starts with a snapshot, then a delta per new message.
        const watching = yield* Deferred.make<void>()
        const live = yield* Effect.forkScoped(
          alice.stream(messagesWatch, { thread: thread.id }).pipe(
            Stream.tap(event => (event._tag === 'Snapshot' ? Deferred.succeed(watching, undefined) : Effect.void)),
            Stream.filter(event => event._tag === 'Delta'),
            Stream.take(3),
            Stream.runCollect,
          ),
        )
        yield* Deferred.await(watching)
        // presence.list (presence built-in) merges alice's open messages.watch from the threads plugin.
        const presence = yield* Effect.flatMap(
          bob.invokeById('presence.list', { thread: thread.id }),
          Schema.decodeUnknownEffect(
            Schema.Struct({ state: Schema.String, watchers: Schema.Array(Schema.Struct({ participant: Schema.String, source: Schema.String })) }),
          ),
        )
        assert.strictEqual(presence.state, 'attended', 'a human is watching')
        assert.deepInclude(presence.watchers, { participant: 'alice', source: 'subscription' })

        const text = (value: string) => [{ _tag: 'Text' as const, text: value }] as const
        yield* alice.invoke(messagesSend, { thread: thread.id, parts: text('the login form 500s on submit') }, { correlationId: 'alice-1' })
        yield* bob.invoke(messagesSend, { thread: thread.id, parts: text('I can reproduce it with an empty password') })
        yield* reviewer.invoke(messagesSend, { thread: thread.id, parts: text('the handler does not validate input before hashing') })

        const deltas = yield* Fiber.join(live).pipe(Effect.timeout('10 seconds'))
        const authors = deltas.flatMap(event => (event._tag === 'Delta' ? [`${event.message.author.kind}:${event.message.author.id}`] : []))
        assert.deepStrictEqual(authors, ['human:alice', 'human:bob', 'agent:reviewer'], 'live, in seq order, with server-side provenance')

        // Every participant reads the same thread with the same provenance; a payload can not choose its author.
        const page = yield* reviewer.invoke(messagesList, { thread: thread.id })
        assert.deepStrictEqual(
          page.messages.map(message => [message.seq, message.author.id, message.author.kind]),
          [
            [1, 'alice', 'human'],
            [2, 'bob', 'human'],
            [3, 'reviewer', 'agent'],
          ],
        )
        assert.strictEqual(page.messages[0]?.correlationId, 'alice-1', 'the caller-chosen correlation id is kept for tracing')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Bundling plus one server process and three WebSocket clients.
    60_000,
  )
})
