import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { uiOperations } from '@notrecode/runtime-contracts/ui'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { threadsPlugin } from '@notrecode/threads'
import { messagesList, messagesWatch } from '@notrecode/threads/contracts'
import { type Authenticated, layerStaticTokens, serve } from '@notrecode/transport'
import { connect, type TransportClient } from '@notrecode/transport/client'
import { Deferred, Effect, Fiber, Option, Queue, Ref, Schema, Stream } from 'effect'
import { membersAdd, membersRemove, orgsCreate, threadsAccess } from '../src/contracts.ts'
import { accessAnswer, type DeviceRow, type DeviceRows, pageStore, persistingPages } from '../src/persisted-pages.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, createThread, database, root, send } from './harness.ts'

const signedIn = (who: Invocation): Authenticated => ({ participant: who.participant, scope: {} })
const tokens = new Map([
  ['alice-token', signedIn(alice)],
  ['bob-token', signedIn(bob)],
])
const kept = { keep: true }
/** The access rules' own refusal: a server that does not expose the operation denies it too, and proves nothing here. */
const refusedAsStranger = (error: unknown, where: string) => {
  assert.instanceOf(error, OperationDenied, where)
  assert.include(error instanceof OperationDenied ? error.reason : '', 'is not a member of organization acme', where)
}

/** The real access rules behind a real server: `root` owns `acme`, alice and bob are its members, alice started a thread. */
const served = Effect.gen(function* () {
  // While set, the server breaks on the access question.
  const breaks = yield* Ref.make(false)
  const breaking = definePlugin({
    id: 'breaking-access',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(threadsAccess).around({
        name: 'breaking',
        wrap: next => input => Effect.flatMap(Ref.get(breaks), broken => (broken ? Effect.die(new Error('the access rules broke')) : next(input))),
      }),
    ]),
  })
  const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), uiHostPlugin(), breaking])
  yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
  const add = (participant: string) => kernel.invoke(membersAdd, { org: 'acme', participant, role: 'member' }).pipe(withInvocation(root))
  for (const participant of ['alice', 'bob']) yield* add(participant)
  const thread = yield* createThread(kernel, alice)
  for (const words of ['one', 'two', 'three']) yield* send(kernel, thread.id, alice, words)
  const newest = yield* kernel.invoke(messagesList, { thread: thread.id, order: 'desc', limit: 1 }).pipe(withInvocation(alice))
  const cursor = newest.next ?? assert.fail('the thread has an older page')
  const server = yield* serve({ expose: [messagesList.id, messagesWatch.id, threadsAccess.id, uiContributions.id, uiOperations.id], port: 0 }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(tokens)),
  )
  /** A tab over the device's rows, its pages kept the way the web client keeps them. */
  const tab = (options: { readonly token: string; readonly rows: Map<string, DeviceRow> }) =>
    Effect.gen(function* () {
      const connected = yield* Deferred.make<TransportClient>()
      const written = yield* Queue.unbounded<void>()
      const device: DeviceRows = {
        get: key => Effect.sync(() => Option.fromNullishOr(options.rows.get(key))),
        write: change =>
          Effect.andThen(
            Effect.sync(() => {
              for (const row of change.put) options.rows.set(row.key, row)
              for (const key of change.remove) options.rows.delete(key)
            }),
            Queue.offer(written, undefined),
          ),
        sizes: Effect.sync(() => Array.from(options.rows.values(), row => ({ key: row.key, at: row.at, bytes: row.bytes }))),
        clear: Effect.sync(() => options.rows.clear()),
      }
      const store = yield* pageStore({
        rows: device,
        access: id => accessAnswer(Effect.flatMap(Deferred.await(connected), client => client.invoke(threadsAccess, { thread: id }))),
      })
      const socket = yield* connect(server.wsUrl, { token: options.token, catalogs: [uiContributions.id, uiOperations.id] })
      yield* Deferred.succeed(connected, socket)

      return { client: yield* persistingPages({ client: socket, store }), written }
    })
  const remove = (participant: string) => kernel.invoke(membersRemove, { org: 'acme', participant, confirm: true }).pipe(withInvocation(root))

  return { tab, add, remove, breaks, older: { thread: thread.id, order: 'desc', cursor } as const }
})

/** Words only the stored page has: an answer holding them was drawn from the device. */
const onlyOnDevice = 'only on the device'

/** A device holding one older page Alice read, its words changed so a draw from the device shows. */
const keptByAlice = (t: Effect.Success<typeof served>) =>
  Effect.gen(function* () {
    const rows = new Map<string, DeviceRow>()
    const open = yield* t.tab({ token: 'alice-token', rows })
    yield* open.client.invoke(messagesList, t.older, kept)
    yield* Queue.take(open.written)
    const row = Array.from(rows.values())[0] ?? assert.fail('the page is on the device')
    const words = JSON.stringify(row.value)
    assert.include(words, '"two"')
    const stored = { ...row, value: yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(words.replaceAll('"two"', `"${onlyOnDevice}"`)) }
    rows.set(row.key, stored)

    return { rows, stored }
  })

describe('what a page keeps once its reader loses access', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('a stored page is not drawn, in a reloaded tab or in one that opens the thread again, and leaves the device', () =>
      Effect.gen(function* () {
        const t = yield* served
        const rows = new Map<string, DeviceRow>()
        const open = yield* t.tab({ token: 'alice-token', rows })
        assert.isAbove((yield* open.client.invoke(messagesList, t.older, kept)).messages.length, 0)
        yield* Queue.take(open.written)
        assert.strictEqual(rows.size, 1, 'the page is on the device')

        yield* t.remove('alice')
        const reloaded = yield* t.tab({ token: 'alice-token', rows })
        refusedAsStranger(yield* Effect.flip(reloaded.client.invoke(messagesList, t.older, kept)), 'a reloaded tab')
        refusedAsStranger(yield* Effect.flip(Stream.runDrain(open.client.stream(messagesWatch, { thread: t.older.thread }))), 'the live thread')
        refusedAsStranger(yield* Effect.flip(open.client.invoke(messagesList, t.older, kept)), 'the tab that opens it again')
        assert.strictEqual(rows.size, 0, 'nothing of the thread stays on the device')
      }).pipe(Effect.provide(database)),
    )

    it.effect('a server that breaks on the access question draws nothing from the device and deletes nothing', () =>
      Effect.gen(function* () {
        const t = yield* served
        const { rows, stored } = yield* keptByAlice(t)
        yield* Ref.set(t.breaks, true)
        const reloaded = yield* t.tab({ token: 'alice-token', rows })
        const answer = yield* reloaded.client.invoke(messagesList, t.older, kept)
        assert.notInclude(JSON.stringify(answer), onlyOnDevice, "the server's answer, not the device's")
        assert.deepStrictEqual([...rows.values()], [stored], 'the page is still on the device')

        yield* Ref.set(t.breaks, false)
        const again = yield* t.tab({ token: 'alice-token', rows })
        assert.include(JSON.stringify(yield* again.client.invoke(messagesList, t.older, kept)), onlyOnDevice, 'drawn from the device once the server answers')
      }).pipe(Effect.provide(database)),
    )

    it.effect('access given back reads the thread again, and keeps its pages again', () =>
      Effect.gen(function* () {
        const t = yield* served
        const { rows } = yield* keptByAlice(t)
        yield* t.remove('alice')
        const { client, written } = yield* t.tab({ token: 'alice-token', rows })
        refusedAsStranger(yield* Effect.flip(client.invoke(messagesList, t.older, kept)), 'while removed')
        assert.strictEqual(rows.size, 0, 'nothing of the thread stays on the device')
        yield* Queue.clear(written)

        yield* t.add('alice')
        assert.isAbove((yield* client.invoke(messagesList, t.older, kept)).messages.length, 0)
        yield* Queue.take(written)
        assert.strictEqual(rows.size, 1, 'the page is on the device again')
      }).pipe(Effect.provide(database)),
    )

    it.effect("the second person to sign in on a browser never draws the first one's stored page", () =>
      Effect.gen(function* () {
        const t = yield* served
        const { rows, stored } = yield* keptByAlice(t)
        const asMember = yield* t.tab({ token: 'bob-token', rows })
        const answer = yield* asMember.client.invoke(messagesList, t.older, kept)
        assert.notInclude(JSON.stringify(answer), onlyOnDevice, "the server's answer to bob, not alice's page")

        yield* t.remove('bob')
        const asStranger = yield* t.tab({ token: 'bob-token', rows })
        refusedAsStranger(yield* Effect.flip(asStranger.client.invoke(messagesList, t.older, kept)), 'bob once removed')
        assert.deepStrictEqual([...rows.values()], [stored], "alice's page is still hers")
      }).pipe(Effect.provide(database)),
    )

    // Bob did not start the thread, so its pages are only in his tab's memory: the watch he loses is what tells the tab.
    it.effect('a page kept in memory is dropped when the live thread is cut', () =>
      Effect.gen(function* () {
        const t = yield* served
        const { client } = yield* t.tab({ token: 'bob-token', rows: new Map() })
        const watching = yield* Deferred.make<void>()
        const cut = yield* client.stream(messagesWatch, { thread: t.older.thread }).pipe(
          Stream.runForEach(() => Deferred.succeed(watching, undefined)),
          Effect.flip,
          Effect.forkChild,
        )
        yield* Deferred.await(watching)
        yield* client.invoke(messagesList, t.older, kept)

        yield* t.remove('bob')
        refusedAsStranger(yield* Fiber.join(cut), 'the live thread')
        refusedAsStranger(yield* Effect.flip(client.invoke(messagesList, t.older, kept)), 'the page after the cut')
      }).pipe(Effect.provide(database)),
    )

    // The catalogs name what is installed, for whoever asks: a kept one holds nothing the server would now refuse.
    it.effect('a kept catalog is what the server still answers the same person', () =>
      Effect.gen(function* () {
        const t = yield* served
        const open = yield* t.tab({ token: 'alice-token', rows: new Map() })
        const before = { contributions: yield* open.client.invoke(uiContributions, {}), operations: yield* open.client.invoke(uiOperations, {}) }

        yield* t.remove('alice')
        const fresh = yield* t.tab({ token: 'alice-token', rows: new Map() })
        assert.deepStrictEqual(yield* fresh.client.invoke(uiContributions, {}), before.contributions)
        assert.deepStrictEqual(yield* fresh.client.invoke(uiOperations, {}), before.operations)
        assert.isAbove(before.operations.queries.length, 0)
      }).pipe(Effect.provide(database)),
    )
  })
})
