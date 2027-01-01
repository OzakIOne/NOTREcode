import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { agentRun } from '@notrecode/agent-loop/contracts'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsList } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Cause, Deferred, Effect, Logger, Ref, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { chatBridgeBind, chatBridgeGuests, chatBridgeThread } from '../src/index.ts'
import { letIn, messagesOf, type Recording, serving, session, textOf } from './harness.ts'

/**
 * Multiplayer M45 (D116, VISION §6 item 24): a person who can post in a Discord thread bridged to a notrecode thread talks
 * to it as the guest `bridge:discord:<user>`, with at most the right the owner picked for that thread — comment or queue,
 * never admin, never another thread — and the agent's answer goes back to the same Discord thread. Off by default.
 */
const timeout = 25_000
const owner = 'discord-owner'
const stranger = 'stranger'
const guest = `bridge:discord:${stranger}`

const say = (chat: Recording, input: { readonly id: string; readonly author: string; readonly text: string; readonly place?: string }) =>
  chat.say({ id: input.id, place: input.place ?? 'place-1', guild: 'guild-1', authorId: input.author, authorName: input.author, text: input.text })

const Grants = Schema.Struct({ grants: Schema.Array(Schema.Struct({ participant: Schema.String, rights: Schema.Array(Schema.String) })) })
const grantsOf = (kernel: KernelShape, thread: string) =>
  Effect.map(kernel.invokeEncoded('threads.access', { thread }), Schema.decodeUnknownSync(Grants)).pipe(
    Effect.map(access => access.grants.map(grant => [grant.participant, [...grant.rights]] as const)),
  )

const Comments = Schema.Struct({ comments: Schema.Array(Schema.Struct({ text: Schema.String, author: Schema.Struct({ id: Schema.String }) })) })
const commentsOf = (kernel: KernelShape, thread: string) =>
  Effect.map(kernel.invokeEncoded('comments.list', { thread }), Schema.decodeUnknownSync(Comments)).pipe(Effect.map(list => list.comments))

const bound = Effect.fnUntraced(function* (kernel: KernelShape, chat: Recording, title = 'Discord guests') {
  const thread = yield* kernel.invoke(threadsCreate, { title })
  yield* kernel.invoke(chatBridgeBind, { thread: thread.id })
  yield* chat.nextPost

  return thread.id
})

/** Waits until the thread holds `count` messages (a guest's send lands through the listener's fiber). */
const settled = (kernel: KernelShape, thread: string, count: number) =>
  messagesOf(kernel, thread).pipe(
    Effect.filterOrFail(messages => messages.length >= count),
    Effect.retry({ times: 60, schedule: undefined }),
    Effect.delay('50 millis'),
    Effect.timeout('6 seconds'),
  )

/** Whom an agent's tool call is for, walking `onBehalfOf` as the members policy does (whose rights, whose approvals). */
const subjectOf = (participant: Participant): string => (participant.onBehalfOf === undefined ? participant.id : subjectOf(participant.onBehalfOf))

/** A tool that records whom each call is for: what a shared thread's approval policy (D48) decides on. */
const probing = Effect.fnUntraced(function* (duringFirst: Effect.Effect<unknown> = Effect.void) {
  const callers = yield* Ref.make<ReadonlyArray<string>>([])

  const probe = defineOperation({
    id: 'fixture.probe',
    kind: 'query',
    description: 'Probes who the call is for.',
    input: Schema.Struct({}),
    output: Schema.Struct({ ok: Schema.Boolean }),
  })
  const plugin = definePlugin({
    id: 'fixture-probe',
    version: '1.0.0',
    operations: [probe],
    setup: Effect.succeed([
      exposeTools({ name: 'fixture-probe', entries: [{ _tag: 'Tool', operation: probe.id, title: 'Probe' }] }),
      contribute(probe).impl({
        name: 'probe',
        run: () =>
          Effect.flatMap(Effect.service(CurrentInvocation), invocation =>
            Ref.updateAndGet(callers, list => [...list, subjectOf(invocation.participant)]).pipe(
              Effect.tap(list => (list.length === 1 ? duringFirst : Effect.void)),
              Effect.as({ ok: true }),
            ),
          ),
      }),
    ]),
  })
  let calls = 0
  const options = {
    sharing: true,
    plugins: [plugin],
    agents: [{ id: 'prober', systemPrompt: 'You probe.', tools: [probe.id] }],
    profile: 'prober',
    script: () => (calls++ % 2 === 0 ? { toolCalls: [{ name: 'fixture_probe', params: {} }] } : { text: ['probed'] }),
  }
  return { options, callers: Ref.get(callers) }
})

describe('Discord guests on a bridged thread', () => {
  it.live(
    'are off by default: a stranger’s post stays a plain line from the bridge, starts no turn and is granted nothing',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* bound(kernel, chat)
          yield* serving(kernel)
          assert.strictEqual((yield* kernel.invoke(chatBridgeThread, { thread })).guests, 'off')
          yield* say(chat, { id: 'm1', author: stranger, text: 'hello from Discord' })
          const [line] = yield* settled(kernel, thread, 1)
          assert.strictEqual(line?.author.id, 'chat-bridge', 'the bridge relays it as before')
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [], 'nobody was admitted')
          assert.lengthOf(yield* kernel.invoke(runsList, { threadId: thread, kind: 'agent.turn' }), 0)
        }),
      ),
    timeout,
  )

  it.live(
    'queue: the stranger speaks as bridge:discord:<user>, holds read and queue on this thread only, and the answer comes back to the same Discord thread',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* bound(kernel, chat)
          const other = yield* kernel.invoke(threadsCreate, { title: 'Not bridged' })
          yield* serving(kernel)
          const set = yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' })
          assert.strictEqual(set.rights, 'queue')
          assert.strictEqual(set.setBy, 'owner')
          yield* say(chat, { id: 'm1', author: stranger, text: 'can you fix the parser?' })
          yield* letIn(kernel, chat, thread, guest)
          const answer = yield* chat.nextPost
          assert.strictEqual(answer.place, 'place-1', 'the same Discord thread')
          assert.include(answer.text, 'parser fixed')
          const messages = yield* messagesOf(kernel, thread)
          const asked = messages.find(message => textOf(message).includes('can you fix the parser?'))
          assert.strictEqual(asked?.author.id, guest, 'the guest is the author, not the bridge')
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'queue']]])
          assert.deepStrictEqual(yield* grantsOf(kernel, other.id), [], 'never another thread')
          const refused = yield* Effect.flip(
            kernel
              .invoke(messagesSend, { thread: other.id, parts: [{ _tag: 'Text', text: 'sneaking in' }] })
              .pipe(withInvocation({ participant: { id: guest, kind: 'human' }, scope: { thread: other.id }, correlationId: 'sneak' })),
          )
          assert.isDefined(refused)
        }),
      ),
    timeout,
  )

  it.live(
    'a guest’s turn has no more authority than a prompter’s: its agent acts for the bridge, never for the person who let guests in',
    () =>
      Effect.gen(function* () {
        const probe = yield* probing()
        yield* session(probe.options, ({ kernel, chat }) =>
          Effect.gen(function* () {
            const thread = yield* bound(kernel, chat)
            yield* serving(kernel)
            yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' })
            yield* say(chat, { id: 'm1', author: owner, text: 'prompter asks' })
            yield* chat.nextPost
            yield* say(chat, { id: 'm2', author: stranger, text: 'guest asks' })
            yield* letIn(kernel, chat, thread, guest)
            assert.include((yield* chat.nextPost).text, 'probed', 'the guest’s answer still comes back')
            // The person who turned guests on created the thread: a turn on their behalf would never ask before a
            // workspace change, under any approval policy, while a prompter's turn does.
            assert.deepStrictEqual(yield* probe.callers, ['chat-bridge', 'chat-bridge'])
          }),
        )
      }),
    timeout,
  )

  it.live(
    'a guest’s post while the owner’s own turn runs stays out of it, and the bridge answers it once that turn ended',
    () =>
      Effect.gen(function* () {
        const working = yield* Deferred.make<void>()
        const posted = yield* Deferred.make<void>()
        const probe = yield* probing(Deferred.succeed(working, undefined).pipe(Effect.andThen(Deferred.await(posted))))
        const prompts: Array<string> = []
        const script = (request: ModelRequest) => {
          prompts.push(JSON.stringify(request.messages))

          return probe.options.script()
        }
        yield* session({ ...probe.options, script }, ({ kernel, chat }) =>
          Effect.gen(function* () {
            const thread = yield* bound(kernel, chat)
            yield* serving(kernel)
            yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' })
            yield* kernel.invoke(agentRun, { threadId: thread, agent: 'prober', message: { parts: [{ _tag: 'Text', text: 'owner works' }] } })
            yield* Deferred.await(working)
            yield* say(chat, { id: 'm1', author: stranger, text: 'guest asks meanwhile' })
            yield* letIn(kernel, chat, thread, guest)
            yield* settled(kernel, thread, 2)
            yield* Deferred.succeed(posted, undefined)
            const answers = yield* chat.nextPost.pipe(Effect.repeat({ until: post => post.text.includes('probed'), times: 5 }), Effect.andThen(chat.nextPost))
            assert.include(answers.text, 'probed', 'the guest’s answer follows the owner’s')
            assert.include(answers.text, 'prober', 'on the profile the owner chose for the chat')
            assert.deepStrictEqual(yield* probe.callers, ['owner', 'chat-bridge'], 'nothing the guest wrote was read under the owner’s name')
            assert.deepStrictEqual(
              prompts.map(prompt => prompt.includes('guest asks meanwhile')),
              [false, false, true, true],
            )
          }),
        )
      }),
    timeout,
  )

  it.live(
    'a guest’s post waits when the chat’s profile cannot be read: no turn starts for it on another profile or under the owner’s name',
    () =>
      Effect.gen(function* () {
        const working = yield* Deferred.make<void>()
        const posted = yield* Deferred.make<void>()
        const refused = yield* Deferred.make<string>()
        const database = yield* Deferred.make<SqlClient.SqlClient>()
        const probe = yield* probing(Deferred.succeed(working, undefined).pipe(Effect.andThen(Deferred.await(posted))))
        const prompts: Array<string> = []
        const script = (request: ModelRequest) => {
          prompts.push(JSON.stringify(request.messages))

          return probe.options.script()
        }
        const watching = definePlugin({
          id: 'fixture-database',
          version: '1.0.0',
          setup: Effect.gen(function* () {
            yield* Deferred.succeed(database, yield* SqlClient.SqlClient)

            return []
          }),
        })
        // A turn refused before it starts leaves no run and no event: the server's log is where it is said.
        const runtime = yield* Effect.context()
        const logger = Logger.make<unknown, void>(options => {
          const line = `${JSON.stringify(options.message)} ${Cause.pretty(options.cause)}`
          if (line.includes('no turn started on thread')) Effect.runForkWith(runtime)(Deferred.succeed(refused, line))
        })
        yield* session({ ...probe.options, plugins: [...probe.options.plugins, watching], script }, ({ kernel, chat }) =>
          Effect.gen(function* () {
            const sql = yield* Deferred.await(database)
            const thread = yield* bound(kernel, chat)
            yield* serving(kernel)
            yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' })
            yield* kernel.invoke(agentRun, { threadId: thread, agent: 'prober', message: { parts: [{ _tag: 'Text', text: 'owner works' }] } })
            yield* Deferred.await(working)
            yield* say(chat, { id: 'm1', author: stranger, text: 'guest asks meanwhile' })
            yield* letIn(kernel, chat, thread, guest)
            yield* settled(kernel, thread, 2)
            yield* sql`ALTER TABLE chat_bindings RENAME TO chat_bindings_away`
            yield* Deferred.succeed(posted, undefined)
            assert.include(yield* Deferred.await(refused).pipe(Effect.timeout('8 seconds')), 'read the chat bindings')
            assert.deepStrictEqual(yield* probe.callers, ['owner'], 'nothing ran for the guest')
            assert.deepStrictEqual(
              prompts.map(prompt => prompt.includes('guest asks meanwhile')),
              [false, false],
              'no turn read what the guest wrote',
            )
            assert.lengthOf(yield* kernel.invoke(runsList, { threadId: thread, kind: 'agent.turn' }), 1)
            assert.include((yield* messagesOf(kernel, thread)).map(textOf).join('\n'), 'guest asks meanwhile', 'it stays on the thread')
          }),
        ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: true })))
      }),
    timeout,
  )

  it.live(
    'comment: the stranger’s post becomes a comment on the latest message and starts no turn',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* bound(kernel, chat)
          yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'Here is the plan.' }] })
          yield* chat.nextPost
          yield* serving(kernel)
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'comment' })
          yield* say(chat, { id: 'm1', author: stranger, text: 'looks risky to me' })
          yield* letIn(kernel, chat, thread, guest)
          const comments = yield* commentsOf(kernel, thread).pipe(
            Effect.filterOrFail(list => list.length > 0),
            Effect.retry({ times: 60 }),
            Effect.delay('50 millis'),
            Effect.timeout('6 seconds'),
          )
          assert.deepStrictEqual(
            comments.map(comment => [comment.author.id, comment.text]),
            [[guest, 'looks risky to me']],
          )
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [[guest, ['read', 'comment']]])
          assert.lengthOf(yield* messagesOf(kernel, thread), 1, 'nothing was queued for the agent')
          assert.lengthOf(yield* kernel.invoke(runsList, { threadId: thread, kind: 'agent.turn' }), 0)
        }),
      ),
    timeout,
  )

  it.live(
    'a guest whose share the owner revoked is told so in one line and is never admitted again',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* bound(kernel, chat)
          yield* serving(kernel)
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' })
          yield* say(chat, { id: 'm1', author: stranger, text: 'first' })
          yield* letIn(kernel, chat, thread, guest)
          yield* chat.nextPost
          yield* kernel.invokeEncoded('threads.unshare', { thread, with: guest })
          yield* say(chat, { id: 'm2', author: stranger, text: 'second' })
          const refusal = yield* chat.nextPost
          assert.strictEqual(refusal.place, 'place-1')
          assert.include(refusal.text, 'not admitted')
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [], 'the revoked share was not minted again')
          assert.isUndefined(
            (yield* messagesOf(kernel, thread)).find(message => textOf(message).includes('second')),
            'the refused post never reached the thread',
          )
        }),
      ),
    timeout,
  )

  it.live(
    'the owner’s own posts still prompt as before while guests are on',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* bound(kernel, chat)
          yield* serving(kernel)
          yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'comment' })
          yield* say(chat, { id: 'm1', author: owner, text: 'owner asks' })
          assert.include((yield* chat.nextPost).text, 'parser fixed')
          const asked = (yield* messagesOf(kernel, thread)).find(message => textOf(message).includes('owner asks'))
          assert.strictEqual(asked?.author.id, 'chat-bridge')
          assert.deepStrictEqual(yield* grantsOf(kernel, thread), [], 'a prompter is no guest')
        }),
      ),
    timeout,
  )

  it.live(
    'with an organization, only who may share the thread turns guests on or off: never a viewer, never a member on another’s thread',
    () =>
      session({ sharing: true }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const thread = yield* bound(kernel, chat)
          const as = (id: string) => withInvocation({ participant: { id, kind: 'human' }, scope: {}, correlationId: id })
          yield* kernel.invokeEncoded('orgs.create', { id: 'acme' }).pipe(as('local'))
          yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'lee', role: 'viewer' }).pipe(as('local'))
          yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'sam', role: 'member' }).pipe(as('local'))
          const state = Effect.map(kernel.invoke(chatBridgeThread, { thread }).pipe(as('local')), each => each.guests)
          for (const person of ['lee', 'sam']) {
            const refused = yield* Effect.flip(kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' }).pipe(as(person)))
            assert.strictEqual(refused._tag, 'OperationDenied', `${person} may not share this thread`)
          }
          assert.strictEqual(yield* state, 'off', 'nobody without manage let guests in')
          assert.strictEqual((yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' }).pipe(as('local'))).rights, 'queue')
          const closed = yield* Effect.flip(kernel.invoke(chatBridgeGuests, { thread, rights: 'off' }).pipe(as('lee')))
          assert.strictEqual(closed._tag, 'OperationDenied', 'a viewer cannot turn them off either, behind the card’s button')
          assert.strictEqual(yield* state, 'queue')
        }),
      ),
    timeout,
  )

  it.live(
    'only a person turns guests on, only on a mirrored thread, and only where sharing is on',
    () =>
      Effect.gen(function* () {
        yield* session({ sharing: true }, ({ kernel, chat }) =>
          Effect.gen(function* () {
            const thread = yield* bound(kernel, chat)
            const byAgent = yield* Effect.flip(
              kernel
                .invoke(chatBridgeGuests, { thread, rights: 'queue' })
                .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread }, correlationId: 'agent' })),
            )
            assert.include(JSON.stringify(byAgent), 'only a person')
            const loose = yield* kernel.invoke(threadsCreate, { title: 'Not mirrored' })
            const unbound = yield* Effect.flip(kernel.invoke(chatBridgeGuests, { thread: loose.id, rights: 'queue' }))
            assert.strictEqual(unbound._tag, 'ChatBridgeRefused')
          }),
        )
        yield* session({}, ({ kernel, chat }) =>
          Effect.gen(function* () {
            const thread = yield* bound(kernel, chat)
            const solo = yield* Effect.flip(kernel.invoke(chatBridgeGuests, { thread, rights: 'queue' }))
            assert.strictEqual(solo._tag, 'ChatBridgeRefused')
            if (solo._tag === 'ChatBridgeRefused') assert.include(solo.hint, 'notre sharing start')
            const off = yield* kernel.invoke(chatBridgeGuests, { thread, rights: 'off' })
            assert.strictEqual(off.rights, 'off', 'turning guests off always works')
          }),
        )
      }),
    timeout,
  )
})
