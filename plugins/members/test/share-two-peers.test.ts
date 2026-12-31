import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { sharesList } from '@notrecode/federation/contracts'
import { startInstallation } from '@notrecode/federation/node'
import { withInvocation } from '@notrecode/kernel/invocation'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { threadsShare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice } from './harness.ts'

const platform = Layer.mergeAll(KeyIdentities.layer.pipe(Layer.provideMerge(NodeCrypto.layer)), FetchHttpClient.layer, NodeServices.layer)

describe('members sharing one thread with several peers', () => {
  // An installation binds a loopback port and signs requests with an Ed25519 key: above the 2 s default under load.
  it.live(
    "sharing a thread with a second peer keeps the first peer's capability",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-members-two-peers-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin()] })
        const first = yield* a.participant('first')
        const second = yield* a.participant('second')

        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'Release' }).pipe(withInvocation(alice))
        const resource = `notre://${a.did.slice('did:key:'.length)}/thread/${thread.id}`

        yield* a.kernel.invoke(threadsShare, { thread: resource, with: first.id, rights: ['read', 'queue'] }).pipe(withInvocation(alice))
        yield* a.kernel.invoke(threadsShare, { thread: resource, with: second.id, rights: ['read'] }).pipe(withInvocation(alice))

        const liveFor = <R extends { readonly resource: string; readonly grantee: string; readonly revoked: boolean }>(
          rows: ReadonlyArray<R>,
          grantee: string,
        ) => rows.filter(row => row.resource === resource && row.grantee === grantee && !row.revoked)
        const shares = yield* a.kernel.invoke(sharesList, { kind: 'thread' }).pipe(withInvocation(alice))
        assert.lengthOf(liveFor(shares, first.id), 1, "sharing the thread with a second peer leaves the first peer's capability live")
        assert.lengthOf(liveFor(shares, second.id), 1, 'the second peer gets the capability the share signed')

        // A renewed share with fewer rights still replaces the capability it supersedes, for that peer alone.
        yield* a.kernel.invoke(threadsShare, { thread: resource, with: first.id, rights: ['read'] }).pipe(withInvocation(alice))
        const renewed = yield* a.kernel.invoke(sharesList, { kind: 'thread' }).pipe(withInvocation(alice))
        const firstLive = liveFor(renewed, first.id)
        assert.lengthOf(firstLive, 1, 'renewing a share with a peer revokes the capability it replaces')
        assert.deepStrictEqual(firstLive[0]?.operations.includes('messages.send'), false, 'the narrowed share no longer queues')
        assert.lengthOf(
          renewed.filter(row => row.resource === resource && row.grantee === first.id),
          2,
          'the superseded capability stays on record as revoked',
        )
        assert.lengthOf(liveFor(renewed, second.id), 1, 'renewing the first peer leaves the second one live')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )
})
