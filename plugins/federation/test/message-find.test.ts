import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { WireError } from '@notrecode/kernel/errors'
import { messagesFind, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Invitation, capabilitiesAccept, capabilitiesGrant } from '../src/contracts.ts'
import { peersOperations } from '../src/peer-contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { as, overTheWire, postSigned, requestPayload, startInstallation, startPair, text } from './harness.ts'

const decodeWireError = Schema.decodeUnknownSync(WireError)

/** An owner from before messages.find: its peer allowlist has no entry for it. */
const hideFind = definePlugin({
  id: 'test-hide-messages-find',
  version: '0.0.0',
  setup: Effect.succeed([
    contribute(peersOperations).finalize({
      name: 'test-hide-messages-find',
      map: known => Effect.succeed(known.filter(entry => entry.operation !== 'messages.find')),
    }),
  ]),
})

describe.concurrent('federation: messages.find on a shared thread', () => {
  it.live(
    'a thread shared for reading answers messages.find from the other installation',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPair
        const alice = yield* a.participant('alice')
        const bob = yield* b.participant('bob')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'Shared find' }).pipe(as(alice))
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        yield* a.kernel.invoke(messagesSend, { thread: thread.id, parts: [text('needle in the shared thread')] }).pipe(as(alice))
        // Only the read grant: messages.find rides it, the capability never names it.
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, {
          resource,
          grantee: bob.id,
          operations: ['messages.list'],
          ttlMs: 60_000,
        })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))

        const answer = yield* b.kernel.invoke(messagesFind, { thread: resource, query: 'needle', kinds: ['user', 'agent'] }).pipe(as(bob))
        assert.deepStrictEqual(
          answer.found.map(hit => [hit.seq, hit.callId, hit.count]),
          [[1, '', 1]],
        )
        assert.strictEqual(answer.newest, 1)
        assert.isNull(answer.searchedTo)
        assert.isFalse(answer.toolsHidden)
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000,
  )

  it.live(
    'a thread not shared is refused, also with a capability for another thread',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPair
        const alice = yield* a.participant('alice')
        const bob = yield* b.participant('bob')
        const shared = yield* a.kernel.invoke(threadsCreate, { title: 'Shared' }).pipe(as(alice))
        const secret = yield* a.kernel.invoke(threadsCreate, { title: 'Not shared' }).pipe(as(alice))
        const resource = ResourceIds.of({ owner: a.did, thread: shared.id })
        const other = ResourceIds.of({ owner: a.did, thread: secret.id })
        yield* a.kernel.invoke(messagesSend, { thread: secret.id, parts: [text('needle secret')] }).pipe(as(alice))
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, {
          resource,
          grantee: bob.id,
          operations: ['messages.list'],
          ttlMs: 60_000,
        })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))

        const unshared = yield* Effect.flip(b.kernel.invoke(messagesFind, { thread: other, query: 'needle', kinds: ['user', 'agent'] }).pipe(as(bob)))
        assert.strictEqual(unshared._tag, 'ThreadNotFound')

        const response = yield* postSigned({
          url: a.url,
          path: '/federation/call',
          payload: requestPayload({
            operation: 'messages.find',
            input: { thread: other, query: 'needle', kinds: ['user'] },
            participant: bob,
            capability: invitation.capability,
            audience: a.did,
          }),
          signer: yield* b.signer('bob'),
        })
        assert.strictEqual(response.status, 403)
        const denied = decodeWireError(response.json)
        assert.strictEqual(denied._tag, 'OperationDenied')
        assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'another resource')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000,
  )

  it.live(
    'an owner on an older version refuses with a typed error saying to update that server',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-find-older-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [hideFind] })
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
        const alice = yield* a.participant('alice')
        const bob = yield* b.participant('bob')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'Older server' }).pipe(as(alice))
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        yield* a.kernel.invoke(messagesSend, { thread: thread.id, parts: [text('needle')] }).pipe(as(alice))
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, {
          resource,
          grantee: bob.id,
          operations: ['messages.list'],
          ttlMs: 60_000,
        })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))

        const refused = yield* Effect.flip(b.kernel.invoke(messagesFind, { thread: resource, query: 'needle', kinds: ['user', 'agent'] }).pipe(as(bob)))
        assert.strictEqual(refused._tag, 'ThreadsStorageFailure')
        assert.include(refused.hint, 'update the server hosting the thread')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000,
  )
})
