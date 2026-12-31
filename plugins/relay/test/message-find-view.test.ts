import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { membersAdd, orgsCreate, threadsShare } from '@notrecode/members/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { type MessagePart, messagesFind, messagesList, messagesSend, threadsCreate, threadsList, threadsSearch } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, type Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { pairDevice, RelaySocket } from '../src/client.ts'
import { devicesPair, relayServe } from '../src/contracts.ts'
import { PairingLinks } from '../src/link.ts'
import { serveRelay } from '../src/node.ts'
import { PairOptions } from '../src/pair-options.ts'
import { relayPlugin } from '../src/plugin.ts'

/**
 * A phone paired with the `view` preset reaches the installation through the real relay, under its own device token, and
 * reads only the thread messages.list gives it. Nothing about tool calls comes back without the approve right, and one
 * messages.find call is bounded.
 */

const root = human('root', { correlationId: 'relay-find-view' })
const asRoot = withInvocation(root)
/** The background command's own writer, as the agent loop writes it. */
const background: Invocation = { participant: { id: 'agent-loop', kind: 'service' }, scope: {}, correlationId: 'relay-find-view-background' }

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay-find-view.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R extends Layer.Success<typeof environment> | Scope.Scope>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(environment))

/** A relay, an installation enforcing membership, and a viewer paired with the `view` preset, shared one thread by hand. */
const stage = Effect.gen(function* () {
  const relay = yield* serveRelay({})
  const kernel = yield* makeKernelWithBus([
    threadsPlugin,
    makeMembersPlugin({ owners: ['root'] }),
    relayPlugin({
      url: relay.wsUrl,
      appUrl: 'https://app.notrecode.test/',
      expandExposure: options => options.expose,
    }),
  ])
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    asRoot,
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)
  yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(asRoot)
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'agent-loop', role: 'member' }).pipe(asRoot)
  const given = yield* kernel.invoke(threadsCreate, { title: 'Given to the view device' }).pipe(asRoot)
  const other = yield* kernel.invoke(threadsCreate, { title: 'Not given' }).pipe(asRoot)
  const send = (thread: string, parts: ReadonlyArray<MessagePart>) => kernel.invoke(messagesSend, { thread, parts }).pipe(asRoot)
  yield* send(given.id, [{ _tag: 'Text', text: 'findme visible' }])
  yield* send(given.id, [{ _tag: 'ToolCall', callId: 'c1', tool: 'shell.run', input: { command: 'toolcallword' } }])
  yield* send(given.id, [{ _tag: 'ToolResult', callId: 'c1', output: { stdout: 'toolresultword' }, isError: false }])
  yield* send(given.id, [{ _tag: 'Text', text: 'x' }])
  yield* send(given.id, [{ _tag: 'Text', text: 'x'.repeat(600) }])
  yield* send(given.id, [{ _tag: 'Text', text: 'originalword shown only elsewhere', redacted: 'shownword in the words shown' }])
  yield* kernel
    .invoke(messagesSend, {
      thread: given.id,
      parts: [{ _tag: 'Text', text: 'stopped a background command: pnpm harbour.', redacted: 'stopped a background command.' }],
    })
    .pipe(withInvocation(background))
  yield* send(other.id, [{ _tag: 'Text', text: 'findme secret in the other thread' }])

  const device = yield* (yield* KeyIdentities).generate
  const pairing = yield* kernel.invoke(devicesPair, { expose: PairOptions.exposeOf('view') }).pipe(asRoot)
  const link = PairingLinks.parse(pairing.link)
  if (Option.isNone(link)) throw new Error(`unparseable pairing link ${pairing.link}`)
  const credentials = yield* pairDevice({ link: link.value, name: 'viewer', device })
  yield* kernel.invoke(threadsShare, { thread: given.id, with: device.did, rights: ['read'] }).pipe(asRoot)
  const client = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

  return { given, other, client }
})

describe('messages.find for a device paired with the view preset', () => {
  it.live(
    'calls messages.find on the thread messages.list gives it, and reaches exactly those threads and no more',
    () =>
      provided(
        Effect.gen(function* () {
          const { given, other, client } = yield* stage
          const listed = yield* client.invoke(messagesList, { thread: given.id })
          assert.isAbove(listed.messages.length, 0)
          const threads = yield* client.invoke(threadsList, {})
          assert.deepStrictEqual(
            threads.threads.map(thread => thread.id),
            [given.id],
            'the device reads only the thread granted to it',
          )
          const answer = yield* client.invoke(messagesFind, { thread: given.id, query: 'findme', kinds: ['user', 'agent'] })
          assert.deepStrictEqual(
            answer.found.map(hit => [hit.seq, hit.callId, hit.count]),
            [[1, '', 1]],
          )

          const listOther = yield* Effect.flip(client.invoke(messagesList, { thread: other.id }))
          const findOther = yield* Effect.flip(client.invoke(messagesFind, { thread: other.id, query: 'findme', kinds: ['user', 'agent'] }))
          assert.strictEqual(listOther._tag, 'OperationDenied')
          assert.strictEqual(findOther._tag, 'OperationDenied')
          if (listOther._tag === 'OperationDenied' && findOther._tag === 'OperationDenied') assert.strictEqual(findOther.reason, listOther.reason)

          const listMissing = yield* Effect.flip(client.invoke(messagesList, { thread: 'no-such-thread' }))
          const findMissing = yield* Effect.flip(client.invoke(messagesFind, { thread: 'no-such-thread', query: 'findme', kinds: ['user', 'agent'] }))
          assert.strictEqual(listMissing._tag, 'ThreadNotFound')
          assert.strictEqual(findMissing._tag, 'ThreadNotFound')

          const undecoded = yield* Effect.flip(client.invokeById('messages.find', { query: 'findme', kinds: ['user'] }))
          assert.strictEqual(undecoded._tag, 'InvalidInput')
        }),
      ),
    20_000,
  )

  it.live(
    'a view device without approve gets no tool-call word in messages.find, and the same answer as for a word nowhere in the thread',
    () =>
      provided(
        Effect.gen(function* () {
          const { given, client } = yield* stage
          const listed = yield* client.invoke(messagesList, { thread: given.id })
          const text = JSON.stringify(listed)
          assert.include(text, 'findme visible')
          assert.notInclude(text, 'toolcallword', 'messages.list redacts the tool call input')
          assert.notInclude(text, 'toolresultword', 'messages.list redacts the tool result')
          assert.notInclude(text, 'originalword', 'messages.list shows the redacted words instead of the original text')
          assert.include(text, 'shownword in the words shown')

          const kindSets: ReadonlyArray<ReadonlyArray<'user' | 'agent' | 'tools'>> = [['tools'], ['user', 'agent', 'tools'], ['user', 'agent']]
          for (const kinds of kindSets) {
            const expected = yield* client.invoke(messagesFind, { thread: given.id, query: 'nowhereword', kinds })
            for (const word of ['toolcallword', 'toolresultword', 'originalword']) {
              const answer = yield* client.invoke(messagesFind, { thread: given.id, query: word, kinds })
              assert.deepStrictEqual(answer, expected, `${word} answers as a word nowhere in the thread`)
              assert.deepStrictEqual(answer.found, [])
              assert.strictEqual(answer.toolsHidden, kinds.includes('tools'))
            }
          }
          const shownKinds: ReadonlyArray<ReadonlyArray<'user' | 'agent' | 'tools'>> = [
            ['user', 'agent'],
            ['user', 'agent', 'tools'],
          ]
          for (const kinds of shownKinds) {
            const answer = yield* client.invoke(messagesFind, { thread: given.id, query: 'shownword', kinds })
            assert.deepStrictEqual(
              answer.found.map(hit => [hit.seq, hit.callId, hit.count]),
              [[6, '', 1]],
            )
            assert.strictEqual(answer.toolsHidden, kinds.includes('tools'))
          }
          assert.deepStrictEqual((yield* client.invoke(messagesFind, { thread: given.id, query: 'shownword', kinds: ['tools'] })).found, [])
        }),
      ),
    20_000,
  )

  it.live(
    'one messages.find call from a view device is bounded: a query over 500 characters is refused and 500 occurrences end the slice',
    () =>
      provided(
        Effect.gen(function* () {
          const { given, client } = yield* stage
          const tooLong = yield* Effect.flip(client.invokeById('messages.find', { thread: given.id, query: 'q'.repeat(501), kinds: ['user'] }))
          assert.strictEqual(tooLong._tag, 'InvalidInput')

          const atLimit = yield* client.invoke(messagesFind, { thread: given.id, query: 'q'.repeat(500), kinds: ['user'] })
          assert.deepStrictEqual(atLimit.found, [])

          const answer = yield* client.invoke(messagesFind, { thread: given.id, query: 'x', kinds: ['user', 'agent'] })
          assert.deepStrictEqual(
            answer.found.map(hit => [hit.seq, hit.callId, hit.count]),
            [[5, '', 600]],
            'the message that passed 500 occurrences comes whole, never cut at 500',
          )
          assert.strictEqual(answer.searchedTo, 5)
          const older = yield* client.invoke(messagesFind, { thread: given.id, query: 'x', kinds: ['user', 'agent'], before: 5 })
          assert.deepStrictEqual(
            older.found.map(hit => [hit.seq, hit.callId, hit.count]),
            [[4, '', 1]],
          )
          assert.isNull(older.searchedTo)
        }),
      ),
    20_000,
  )

  it.live(
    'a view device finds a background command by its shown words only, and gets the same answer as for a word nowhere in the thread',
    () =>
      provided(
        Effect.gen(function* () {
          const { given, client } = yield* stage
          const listed = yield* client.invoke(messagesList, { thread: given.id })
          assert.notInclude(JSON.stringify(listed), 'harbour', 'messages.list shows the redacted words')

          const kindSets: ReadonlyArray<ReadonlyArray<'user' | 'agent' | 'tools'>> = [
            ['user', 'agent'],
            ['user', 'agent', 'tools'],
          ]
          for (const kinds of kindSets) {
            const nowhere = yield* client.invoke(messagesFind, { thread: given.id, query: 'nowhereword', kinds })
            assert.deepStrictEqual(yield* client.invoke(messagesFind, { thread: given.id, query: 'harbour', kinds }), nowhere)
            const shown = yield* client.invoke(messagesFind, { thread: given.id, query: 'stopped', kinds })
            assert.deepStrictEqual(
              shown.found.map(hit => [hit.seq, hit.callId, hit.count]),
              [[7, '', 1]],
            )
          }

          // threads.search through the same device: with `thread` and across all threads.
          const inThreadNowhere = yield* client.invoke(threadsSearch, { query: 'nowhereword', thread: given.id })
          assert.deepStrictEqual(yield* client.invoke(threadsSearch, { query: 'harbour', thread: given.id }), inThreadNowhere)
          const inThreadShown = yield* client.invoke(threadsSearch, { query: 'stopped', thread: given.id })
          assert.notInclude(JSON.stringify(inThreadShown), 'harbour')
          assert.include(JSON.stringify(inThreadShown), 'stopped a background command.')
          const everywhereNowhere = yield* client.invoke(threadsSearch, { query: 'nowhereword' })
          assert.deepStrictEqual(yield* client.invoke(threadsSearch, { query: 'harbour' }), everywhereNowhere)
          const everywhereShown = yield* client.invoke(threadsSearch, { query: 'stopped' })
          assert.include(
            everywhereShown.hits.map(hit => hit.thread.id),
            given.id,
          )
        }),
      ),
    20_000,
  )
})
