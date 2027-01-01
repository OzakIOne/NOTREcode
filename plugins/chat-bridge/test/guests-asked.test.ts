import { assert, describe, it } from '@effect/vitest'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { chatBridgeApproveGuest, chatBridgeBind, chatBridgeDenyGuest, chatBridgeGuests, chatBridgeUnbind } from '../src/index.ts'
import { messagesOf, type Recording, serving, session, textOf } from './harness.ts'

/**
 * Each new chat guest waits for a person (owner, 2026-12-31: "Ask me for each new guest"): with guests on, a first
 * post raises one request in the inbox of whoever turned guests on, in the default approval mode and in full access.
 */
const timeout = 25_000
const owner = 'discord-owner'
const stranger = '998877665544'
const guest = `bridge:discord:${stranger}`

const say = (chat: Recording, input: { readonly id: string; readonly text: string; readonly author?: string }) => {
  const author = input.author ?? stranger
  return chat.say({
    id: input.id,
    place: 'place-1',
    guild: 'guild-1',
    authorId: author,
    authorName: author === stranger ? 'Ada Lovelace' : author,
    text: input.text,
  })
}

const Grants = Schema.Struct({ grants: Schema.Array(Schema.Struct({ participant: Schema.String, rights: Schema.Array(Schema.String) })) })
const grantsOf = (kernel: KernelShape, thread: string) =>
  Effect.map(kernel.invokeEncoded('threads.access', { thread }), Schema.decodeUnknownSync(Grants)).pipe(
    Effect.map(access => access.grants.map(grant => [grant.participant, [...grant.rights]] as const)),
  )

const Inbox = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      notification: Schema.NullOr(
        Schema.Struct({
          kind: Schema.String,
          eventId: Schema.String,
          actions: Schema.Array(Schema.Struct({ id: Schema.String, operation: Schema.String })),
        }),
      ),
    }),
  ),
})
/** The guests who wait for this person's answer. */
const waiting = (kernel: KernelShape) =>
  Effect.map(kernel.invokeEncoded('inbox.list', { view: 'needs-you' }), Schema.decodeUnknownSync(Inbox)).pipe(
    Effect.map(inbox =>
      inbox.items.flatMap(({ id, title, notification }) =>
        notification?.kind === 'chat-bridge.guest-request' ? [{ id, title, eventId: notification.eventId, actions: notification.actions }] : [],
      ),
    ),
  )

const Profile = Schema.Struct({ name: Schema.String })
const nameOf = (kernel: KernelShape, participant: string) =>
  Effect.map(kernel.invokeEncoded('participants.get', { participant }), each => Schema.decodeUnknownSync(Profile)(each).name)

const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `as-${participant.kind}` })

/** A mirrored thread the bridge listens to, with guests set as asked. */
const mirrored = Effect.fnUntraced(function* (kernel: KernelShape, chat: Recording, rights?: 'queue' | 'comment') {
  const thread = (yield* kernel.invoke(threadsCreate, { title: 'Discord guests' })).id
  yield* kernel.invoke(chatBridgeBind, { thread })
  yield* chat.nextPost
  yield* serving(kernel)
  if (rights !== undefined) yield* kernel.invoke(chatBridgeGuests, { thread, rights })

  return thread
})

describe('a new chat guest waits for a person', () => {
  it.live(
    'a first post raises one request in the inbox; approving it lets the guest in and delivers what they wrote',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'hello from chat' })
          assert.include((yield* chat.nextPost).text, 'the owner of this thread was asked')
          const requests = yield* waiting(kernel)
          assert.deepStrictEqual(
            requests.map(item => [item.title, item.actions.map(action => action.operation)]),
            [['Ada Lovelace on Discord asks to talk to “Discord guests”', ['chatBridge.approveGuest', 'chatBridge.denyGuest']]],
          )
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [], 'nobody is in before the answer')
          assert.lengthOf(yield* messagesOf(kernel, thread), 0, 'and nothing they wrote is')

          const row = requests[0]
          yield* kernel.invokeEncoded('inbox.act', { id: row?.id ?? '', eventId: row?.eventId ?? '', action: 'approve' })
          assert.include((yield* chat.nextPost).text, 'Ada Lovelace may talk to this thread now')
          assert.include((yield* chat.nextPost).text, 'parser fixed', 'the agent answers the post that waited')
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'queue']]])
          const first = (yield* messagesOf(kernel, thread)).find(message => textOf(message).includes('hello from chat'))
          assert.strictEqual(first?.author.id, guest)
          assert.strictEqual(yield* nameOf(kernel, guest), 'Ada Lovelace', 'their name is set without another question')
          assert.lengthOf(yield* waiting(kernel), 0, 'the request is closed')

          yield* say(chat, { id: 'm2', text: 'and again' })
          assert.include((yield* chat.nextPost).text, 'parser fixed', 'once in, they are not asked about again')
          assert.lengthOf(yield* waiting(kernel), 0)
        }),
      ),
    timeout,
  )

  it.live(
    'a second post from someone who waits raises no second request, and both are delivered in order',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'first' })
          yield* chat.nextPost
          yield* say(chat, { id: 'm2', text: 'second' })
          yield* say(chat, { id: 'm3', author: owner, text: 'owner asks' })
          // Posts are handled in order: had the second one been answered in the channel, that line would come first.
          assert.include((yield* chat.nextPost).text, 'parser fixed')
          assert.lengthOf(yield* waiting(kernel), 1)
          yield* kernel.invoke(chatBridgeApproveGuest, { thread, guest })
          const theirs = (yield* messagesOf(kernel, thread)).filter(message => message.author.id === guest).map(textOf)
          assert.deepStrictEqual(theirs.toSorted(), ['Ada Lovelace (Discord): first', 'Ada Lovelace (Discord): second'])
        }),
      ),
    timeout,
  )

  it.live(
    'in full-access mode a new guest raises the request too: full access is about an agent’s tools, not about who gets in',
    () =>
      session({ sharing: true, approvals: 'full-access' }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'hello from chat' })
          assert.include((yield* chat.nextPost).text, 'the owner of this thread was asked')
          assert.lengthOf(yield* waiting(kernel), 1)
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [], 'nobody is in before the answer')
          assert.lengthOf(yield* messagesOf(kernel, thread), 0)
          yield* kernel.invoke(chatBridgeApproveGuest, { thread, guest })
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'queue']]])
        }),
      ),
    timeout,
  )

  it.live(
    'denying refuses the guest with one line in the channel, and they are not asked about again',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'hello' })
          yield* chat.nextPost
          yield* kernel.invoke(chatBridgeDenyGuest, { thread, guest })
          assert.include((yield* chat.nextPost).text, 'Ada Lovelace is not admitted to this thread: its owner said no.')
          yield* say(chat, { id: 'm2', text: 'please' })
          yield* say(chat, { id: 'm3', author: owner, text: 'owner asks' })
          assert.include((yield* chat.nextPost).text, 'parser fixed')
          assert.lengthOf(yield* waiting(kernel), 0)
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [])
          assert.isFalse((yield* messagesOf(kernel, thread)).some(message => message.author.id === guest))

          yield* kernel.invoke(chatBridgeApproveGuest, { thread, guest })
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'queue']]], 'a person can still change their mind')
        }),
      ),
    timeout,
  )

  it.live(
    'with guests off a new person is refused as before: their post is a plain line, nobody is asked and nothing is shared',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat)
          yield* say(chat, { id: 'm1', text: 'hello' })
          yield* say(chat, { id: 'm2', author: owner, text: 'owner asks' })
          assert.include((yield* chat.nextPost).text, 'parser fixed')
          assert.lengthOf(yield* waiting(kernel), 0)
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [])
          assert.isFalse((yield* messagesOf(kernel, thread)).some(message => message.author.id === guest))
        }),
      ),
    timeout,
  )

  it.live(
    'no agent, automation or guest answers a request, not even for the owner; the inbox button refuses them too',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'hello' })
          yield* chat.nextPost
          const row = (yield* waiting(kernel))[0]
          assert.isDefined(row, 'a real row to press')
          const person = { id: 'owner', kind: 'human' } as const
          const others: ReadonlyArray<Participant> = [
            { id: 'default', kind: 'agent' },
            { id: 'default', kind: 'agent', onBehalfOf: person },
            { id: 'nightly', kind: 'automation', onBehalfOf: person },
            { id: 'client', kind: 'mcp', onBehalfOf: person },
            { id: 'chat-bridge', kind: 'bot', onBehalfOf: person },
            { id: guest, kind: 'human' },
          ]
          for (const other of others) {
            const who = `${other.kind}:${other.id}`
            for (const operation of [chatBridgeApproveGuest, chatBridgeDenyGuest])
              assert.strictEqual((yield* kernel.invoke(operation, { thread, guest }).pipe(as(other), Effect.result))._tag, 'Failure', who)
            const pressed = yield* kernel
              .invokeEncoded('inbox.act', { id: row?.id ?? '', eventId: row?.eventId ?? '', action: 'approve' })
              .pipe(as(other), Effect.result)
            assert.strictEqual(pressed._tag, 'Failure', `${who} in the inbox`)
          }
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [])
          assert.lengthOf(yield* waiting(kernel), 1, 'the request still waits for the person')
        }),
      ),
    timeout,
  )

  it.live(
    'turning guests off, or ending the mirror, takes the request back; turned on again, the next post asks again',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'hello' })
          yield* chat.nextPost
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'off' })
          assert.lengthOf(yield* waiting(kernel), 0)
          const late = yield* Effect.flip(kernel.invoke(chatBridgeApproveGuest, { thread, guest }))
          assert.include(JSON.stringify(late), 'does not wait to talk to thread')
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'comment' })
          yield* say(chat, { id: 'm2', text: 'hello again' })
          assert.include((yield* chat.nextPost).text, 'the owner of this thread was asked')
          assert.lengthOf(yield* waiting(kernel), 1)
          yield* kernel.invoke(chatBridgeUnbind, { thread, confirm: true })
          assert.lengthOf(yield* waiting(kernel), 0)
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [])
        }),
      ),
    timeout,
  )

  it.live(
    'a guest let in follows the setting without another question',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* mirrored(kernel, chat, 'queue')
          yield* say(chat, { id: 'm1', text: 'first' })
          yield* chat.nextPost
          yield* kernel.invoke(chatBridgeApproveGuest, { thread, guest })
          yield* chat.nextPost
          yield* chat.nextPost
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'comment' })
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'comment']]])
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' })
          yield* say(chat, { id: 'm2', text: 'second' })
          assert.include((yield* chat.nextPost).text, 'parser fixed')
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'queue']]])
          assert.lengthOf(yield* waiting(kernel), 0)
        }),
      ),
    timeout,
  )
})
