import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { FederatedOperations, ResourceId, capabilitiesGrant, federatedOperations } from '../src/contracts.ts'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { startInstallation, startPair } from './harness.ts'

describe.concurrent('federation identities and owner-keyed resource ids', () => {
  it.effect('did:key identities sign, verify, restore from their seed, and reject a changed payload', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const key = yield* identities.generate
      assert.match(key.did, /^did:key:z[1-9A-HJ-NP-Za-km-z]+$/)
      const payload = { hello: 'world', nested: { b: 2, a: 1 } }
      const signature = yield* key.sign(payload)
      assert.isTrue(yield* identities.verify({ did: key.did, payload, signature }))
      assert.isFalse(yield* identities.verify({ did: key.did, payload: { hello: 'mars' }, signature }))
      assert.isFalse(yield* identities.verify({ did: key.did, payload, signature: 'not-a-signature' }))

      const restored = yield* identities.restore(key.seed)
      assert.strictEqual(restored.did, key.did)
      assert.isTrue(yield* identities.verify({ did: key.did, payload, signature: yield* restored.sign(payload) }))
    }).pipe(Effect.provide(nodeFederationLayer)),
  )

  it.effect('a resource id embeds its owner key and round-trips; malformed ids parse to nothing', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const owner = yield* identities.generate
      const resource = ResourceIds.of({ owner: owner.did, thread: 'design-1' })
      assert.isTrue(Schema.is(ResourceId)(resource))
      assert.strictEqual(ResourceIds.ownerOf(resource), owner.did)
      assert.deepStrictEqual(ResourceIds.parse(resource), { owner: owner.did, thread: 'design-1' })
      const agent = ResourceIds.of({ owner: owner.did, kind: 'agent', id: 'reviewer' })
      assert.isTrue(Schema.is(ResourceId)(agent))
      assert.deepStrictEqual(ResourceIds.parseAny(agent), { owner: owner.did, kind: 'agent', id: 'reviewer' })
      assert.isUndefined(ResourceIds.parse(agent), 'an agent id is never routed as a thread')

      for (const malformed of ['thread-1', 'notre:///thread/x', 'notre://not-base58/thread/x', 'notre://zabc/thread/', 'did:key:zabc']) {
        assert.isFalse(Schema.is(ResourceId)(malformed))
        assert.isUndefined(ResourceIds.parse(malformed))
      }
    }).pipe(Effect.provide(nodeFederationLayer)),
  )

  it.effect('the thread operation set is exact; a grant names at least one operation (the allowlist check is in sharing.test.ts)', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual([...federatedOperations], ['messages.send', 'messages.list', 'messages.watch'])
      assert.isTrue(FederatedOperations.includes('messages.watch'))
      assert.isFalse(FederatedOperations.includes('hosting.export'))
      assert.isFalse(FederatedOperations.includes('threads.create'))

      const identities = yield* KeyIdentities
      const owner = yield* identities.generate
      const resource = ResourceIds.of({ owner: owner.did, thread: 'design-1' })
      assert.throws(() =>
        Schema.decodeUnknownSync(capabilitiesGrant.input)({
          resource,
          grantee: owner.did,
          operations: [],
          ttlMs: 60_000,
        }),
      )
      const valid = Schema.decodeUnknownSync(capabilitiesGrant.input)({
        resource,
        grantee: owner.did,
        operations: ['messages.send'],
        ttlMs: 60_000,
      })
      assert.deepStrictEqual(valid.operations, ['messages.send'])
    }).pipe(Effect.provide(nodeFederationLayer)),
  )

  it.live('an installation key and participant keys survive a restart of the same database', () =>
    Effect.gen(function* () {
      const { a, pathOf } = yield* startPair
      const bob = yield* a.participant('bob')
      const restarted = yield* startInstallation({ databasePath: pathOf('a') })
      assert.strictEqual(restarted.did, a.did)
      assert.strictEqual((yield* restarted.participant('bob')).id, bob.id)
      const restartedAgain = yield* startInstallation({ databasePath: pathOf('a') })
      assert.strictEqual(restartedAgain.did, a.did)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})
