import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { capabilitiesAccept, capabilitiesGrant, identitiesEnsure, Invitation, ResourceIds } from '@notrecode/federation/contracts'
import { startInstallation, type Installation } from '@notrecode/federation/node'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import {
  makeParticipantsPlugin,
  participantsAnnounce,
  participantsAvatar,
  participantsGet,
  participantsNickname,
  participantsSet,
} from '@notrecode/participants'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Duration, Effect, Exit, FileSystem, Layer, Path, Schedule, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'

const platform = Layer.mergeAll(KeyIdentities.layer.pipe(Layer.provideMerge(NodeCrypto.layer)), FetchHttpClient.layer, NodeServices.layer)

/** The 1×1 PNG the avatar assertions push: real bytes whose magic bytes say `image/png`. */
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const as = (participant: Invocation['participant'], correlationId: string): Invocation => ({ participant, scope: {}, correlationId })
/** The owner of A's thread: an app-local participant, so it holds the capability A grants. */
const aliceOnA = as({ id: 'alice', kind: 'human' }, 'alice-a')

/** Two installations, each with its own sqlite file, bound port, installation key and kernel, each with profiles. */
const twoInstallations = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-participants-peer-' })
  const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeParticipantsPlugin()] })
  const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [makeParticipantsPlugin()] })

  return { a, b }
})

/** An identity whose key lives on B: what A shares a thread with, and what signs the announcement. */
const homeIdentity = (b: Installation, name: string) =>
  Effect.map(b.kernel.invoke(identitiesEnsure, { name }), created => as({ id: created.did, kind: 'human' }, `${name}-b`))

/** A thread on A shared with `grantee`, granting the thread operations `operations` names. */
const sharedThread = (options: { readonly a: Installation; readonly grantee: string; readonly operations: readonly [string, ...Array<string>] }) =>
  Effect.gen(function* () {
    const thread = yield* options.a.kernel.invoke(threadsCreate, { title: 'Poster' }).pipe(withInvocation(aliceOnA))
    const resource = ResourceIds.of({ owner: options.a.did, thread: thread.id })
    const invitation = yield* options.a.kernel
      .invoke(capabilitiesGrant, { resource, grantee: options.grantee, operations: options.operations, ttlMs: 60_000 })
      .pipe(withInvocation(aliceOnA))

    return { resource, invitation }
  })

/**
 * B's announcement runs in an observer, off capabilities.accept's result path, so it lands after accept returns: read
 * A's profile until it shows the announced state. No fixed sleep: the read is the signal.
 */
const profileUntil = (options: {
  readonly a: Installation
  readonly participant: string
  readonly until: (profile: { readonly source: string; readonly kind: string; readonly name: string }) => boolean
}) =>
  options.a.kernel
    .invoke(participantsGet, { participant: options.participant })
    .pipe(
      withInvocation(aliceOnA),
      Effect.repeat({ until: options.until, schedule: Schedule.spaced(Duration.millis(20)) }),
      Effect.timeout(Duration.seconds(5)),
    )

/** Invitations travel out of band, so the schema round-trip is part of the contract. */
const overTheWire = <A, I>(schema: Schema.Codec<A, I>, value: A): A => Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(value))

describe('participant announcements across installations', () => {
  // Two installations each bind a loopback port and sign requests with Ed25519 keys: above the 2 s default under load.
  it.live(
    "a peer's profile reaches the host after it accepts a capability, and again after it edits its own profile",
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* twoInstallations
        const pepper = yield* homeIdentity(b, 'pepper')
        yield* b.kernel.invoke(participantsSet, { name: 'Betty', avatar: { mediaType: 'image/png', base64: pngBase64 } }).pipe(withInvocation(pepper))
        const { invitation } = yield* sharedThread({ a, grantee: pepper.participant.id, operations: ['messages.send', 'messages.list', 'messages.watch'] })

        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation)).pipe(withInvocation(pepper))
        const announced = yield* profileUntil({ a, participant: pepper.participant.id, until: profile => profile.source === 'peer' })
        assert.deepInclude(announced, {
          participant: pepper.participant.id,
          installation: b.did,
          kind: 'peer',
          name: 'Betty',
          source: 'peer',
        })
        // The avatar bytes travelled with the announcement: A reads them without ever asking B for a URL.
        assert.strictEqual(announced.avatar?.mediaType, 'image/png')
        const avatar = yield* a.kernel.invoke(participantsAvatar, { hash: announced.avatar?.hash ?? '' }).pipe(withInvocation(aliceOnA))
        assert.strictEqual(avatar.base64, pngBase64)

        yield* b.kernel.invoke(participantsSet, { name: 'Beatrice' }).pipe(withInvocation(pepper))
        const renamed = yield* profileUntil({ a, participant: pepper.participant.id, until: profile => profile.name === 'Beatrice' })
        assert.strictEqual(renamed.source, 'peer')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )

  it.live(
    'a peer holding no messages.list capability is refused by the allowlist, and nothing is stored',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* twoInstallations
        const mallory = yield* homeIdentity(b, 'mallory')
        const { resource, invitation } = yield* sharedThread({ a, grantee: mallory.participant.id, operations: ['messages.watch'] })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation)).pipe(withInvocation(mallory))

        const refused = yield* Effect.exit(
          b.kernel
            .invokeEncoded('peers.call', { resource, operation: participantsAnnounce.id, input: { resource, name: 'Mallory' } })
            .pipe(withInvocation(mallory)),
        )
        assert.isTrue(Exit.isFailure(refused), 'announcing rides a messages.list capability on a thread')
        assert.include(JSON.stringify(refused), 'messages.list')
        const profile = yield* a.kernel.invoke(participantsGet, { participant: mallory.participant.id }).pipe(withInvocation(aliceOnA))
        assert.strictEqual(profile.source, 'default')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )

  it.live(
    'a peer cannot announce another identity: the host stores the signed caller, never a field',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* twoInstallations
        const pepper = yield* homeIdentity(b, 'pepper')
        const { resource, invitation } = yield* sharedThread({ a, grantee: pepper.participant.id, operations: ['messages.list'] })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation)).pipe(withInvocation(pepper))
        yield* profileUntil({ a, participant: pepper.participant.id, until: profile => profile.source === 'peer' })

        yield* b.kernel
          .invokeEncoded('peers.call', {
            resource,
            operation: participantsAnnounce.id,
            input: { resource, participant: 'mine', name: 'Spoofed' },
          })
          .pipe(withInvocation(pepper))
        const stored = yield* a.kernel.invoke(participantsGet, { participant: pepper.participant.id }).pipe(withInvocation(aliceOnA))
        assert.strictEqual(stored.name, 'Spoofed')
        const mine = yield* a.kernel.invoke(participantsGet, { participant: 'mine' }).pipe(withInvocation(aliceOnA))
        assert.strictEqual(mine.source, 'default', 'the participant named in the announcement input stays untouched')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )

  it.live(
    'a local nickname wins over the announced name',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* twoInstallations
        const pepper = yield* homeIdentity(b, 'pepper')
        yield* b.kernel.invoke(participantsSet, { name: 'Betty' }).pipe(withInvocation(pepper))
        const { invitation } = yield* sharedThread({ a, grantee: pepper.participant.id, operations: ['messages.list'] })
        yield* a.kernel.invoke(participantsNickname, { participant: pepper.participant.id, name: 'Bee (local)' }).pipe(withInvocation(aliceOnA))

        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation)).pipe(withInvocation(pepper))
        const named = yield* profileUntil({ a, participant: pepper.participant.id, until: profile => profile.kind === 'peer' })
        assert.strictEqual(named.name, 'Bee (local)')
        assert.strictEqual(named.source, 'nickname')
        assert.strictEqual(named.nickname, 'Bee (local)')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )
})
