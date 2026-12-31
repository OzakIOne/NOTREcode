import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { poolsCreate, poolsInvite, poolsJoin } from '../src/contracts.ts'
import { as, human, localInstallation } from './harness.ts'

/** The hint a person needs when federation is not enabled: the command that turns it on. */
const enableFederation = /notre plugins enable federation/

describe('pools without federation', () => {
  it.live('pools.invite names the command that enables federation, not an unknown operation', () =>
    Effect.gen(function* () {
      const kernel = yield* localInstallation()
      const alice = human('alice')
      yield* kernel.invoke(poolsCreate, { id: 'team' }).pipe(as(alice))
      const error = yield* kernel.invoke(poolsInvite, { pool: 'team', grantee: 'bob' }).pipe(as(alice), Effect.flip)

      assert.match(JSON.stringify(error), enableFederation)
      assert.notMatch(JSON.stringify(error), /UnknownOperation|is not registered/)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('pools.join to a peer pool names the command that enables federation, not an unknown operation', () =>
    Effect.gen(function* () {
      const kernel = yield* localInstallation()
      const bob = human('bob')
      const error = yield* kernel.invoke(poolsJoin, { pool: 'notre://zRemoteCoordinator/pool/team' }).pipe(as(bob), Effect.flip)

      assert.match(JSON.stringify(error), enableFederation)
      assert.notMatch(JSON.stringify(error), /UnknownOperation|is not registered/)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
