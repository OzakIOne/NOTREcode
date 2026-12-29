import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { makeNodeHttpServer } from '@notrecode/transport'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Option, Ref, Schema, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Invitation, type SignedHostRecord, capabilitiesAccept, capabilitiesGrant, hostingExport } from '../src/contracts.ts'
import { type Installation } from '../src/node.ts'
import { peersWatch } from '../src/peer-contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { Redirect } from '../src/wire.ts'
import { introduce, invocationOf, overTheWire, startPair, startTrio, text } from './harness.ts'

/**
 * A watch is a long-lived request, but its *opening* is one signed round trip like any other: when the record this
 * installation holds names a host that has already handed the resource on, that host answers `409` with the owner-signed
 * record of the installation that holds it now. A watch that treats that answer as an error never sees a single event,
 * which is what VISION 11.13's transport prerequisite needs: a peer subscription survives the move.
 */

const allOperations = ['messages.watch', 'messages.list', 'messages.send'] as const

/** The first element a peer subscription publishes: what a live watch would carry, as JSON on the wire. */
const firstPeerEvent = (installation: Installation, participant: Invocation['participant'], resource: string) =>
  installation.kernel
    .stream(peersWatch, { resource, operation: 'messages.watch', input: { thread: resource } })
    .pipe(Stream.provideService(CurrentInvocation, invocationOf(participant)), Stream.runHead)

/** The `{ _tag: 'Snapshot', messages }` an opened `messages.watch` starts on; its messages stay JSON on the wire. */
const SnapshotHead = Schema.Struct({ _tag: Schema.Literal('Snapshot'), messages: Schema.Array(Schema.Json) })

/**
 * A host that speaks the wire badly and counts the paths it was asked: it takes whatever answer the test sets, so a 409
 * can carry a body no real host would send. Its 204 default lets an export complete, which is how a signed record that
 * names an address other than a running installation comes to exist.
 */
const cannedHost = Effect.gen(function* () {
  const answer = yield* Ref.make<{ readonly status: number; readonly body: unknown }>({ status: 204, body: null })
  const seen = yield* Ref.make<ReadonlyArray<string>>([])
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1', gracefulShutdownTimeout: 0 })
  yield* Effect.forkScoped(
    server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        yield* Ref.update(seen, paths => [...paths, request.url])
        const at = yield* Ref.get(answer)

        if (at.status === 204) return HttpServerResponse.empty({ status: 204 })
        return HttpServerResponse.jsonUnsafe(at.body, { status: at.status })
      }),
    ),
  )

  return {
    url: HttpServer.formatAddress(server.address),
    answer: (value: { readonly status: number; readonly body: unknown }) => Ref.set(answer, value),
    seen: Ref.get(seen),
  }
})

/** A 409 body naming `host`, in the exact wire form the client decodes. */
const redirectBody = (host: SignedHostRecord) => Schema.encodeSync(Redirect)({ _tag: 'Redirect', host })

describe.concurrent('federation: a peer watch reopens after an owner-signed move', () => {
  it.live(
    'follows the shared resource host before the first event',
    () =>
      Effect.gen(function* () {
        const { a, b, c } = yield* startTrio
        yield* introduce({ owner: a, target: c })
        const bob = yield* b.participant('bob')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'watched across a move' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('before the move')] })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: [...allOperations], ttlMs: 60_000 })
        // The holder accepts the invitation it was given, so its host record still names the old host when it subscribes.
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        yield* a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true })

        const first = yield* firstPeerEvent(b, bob, resource)

        assert.isTrue(Option.isSome(first), 'the watch published an event instead of ending on the 409')
        const decoded = yield* Effect.fromOption(first).pipe(
          Effect.flatMap(json => Schema.decodeUnknownEffect(SnapshotHead)(json)),
          Effect.orDie,
        )
        // The event is the real thread content, read from the installation the owner-signed record names now.
        assert.include(JSON.stringify(decoded.messages), 'before the move')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // three installations and a loopback HTTP handshake between two of them
  )

  it.live(
    'a 409 that is not this resource move fails without calling an unverified address',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPair
        const bob = yield* b.participant('bob')
        const elsewhere = yield* b.participant('elsewhere')
        const other = yield* b.participant('other')
        const redirected = yield* cannedHost
        const unverified = yield* cannedHost
        const resource = ResourceIds.of({ owner: a.did, thread: (yield* a.kernel.invoke(threadsCreate, { title: 'redirected' })).id })
        const otherResource = ResourceIds.of({ owner: a.did, thread: (yield* a.kernel.invoke(threadsCreate, { title: 'other' })).id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: [...allOperations], ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        // A signed record for another resource, naming an address this caller has no reason to sign a request for.
        const moved = yield* a.kernel.invoke(hostingExport, {
          resource: otherResource,
          to: { installation: other.id, url: unverified.url },
          confirm: true,
        })
        assert.strictEqual(moved._tag, 'Exported')
        if (moved._tag !== 'Exported') return
        const beforeUnverified = yield* unverified.seen

        yield* a.kernel.invoke(hostingExport, { resource, to: { installation: elsewhere.id, url: redirected.url }, confirm: true })

        // A 409 whose body is not a redirect at all.
        yield* redirected.answer({ status: 409, body: { _tag: 'Moved' } })
        const malformed = yield* Effect.flip(firstPeerEvent(b, bob, resource))
        assert.strictEqual(malformed._tag, 'HostUnreachable')
        assert.include(malformed._tag === 'HostUnreachable' ? malformed.reason : '', 'cannot decode')

        // A 409 whose body is a validly signed record, for a different resource: that is not a move of this one.
        yield* redirected.answer({ status: 409, body: redirectBody(moved.bundle.host) })
        const unrelated = yield* Effect.flip(firstPeerEvent(b, bob, resource))
        assert.strictEqual(unrelated._tag, 'InvalidRecord')
        assert.include(unrelated._tag === 'InvalidRecord' ? unrelated.reason : '', otherResource)

        assert.deepStrictEqual(yield* unverified.seen, beforeUnverified, 'no request went to the address the unrelated record names')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, two hosts standing in for misbehaving peers
  )

  it.live(
    'a host that keeps redirecting stops at the cap instead of looping',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPair
        const bob = yield* b.participant('bob')
        const looped = yield* cannedHost
        const resource = ResourceIds.of({ owner: a.did, thread: (yield* a.kernel.invoke(threadsCreate, { title: 'looping' })).id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: [...allOperations], ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        const moved = yield* a.kernel.invoke(hostingExport, {
          resource,
          to: { installation: (yield* b.participant('looped')).id, url: looped.url },
          confirm: true,
        })
        assert.strictEqual(moved._tag, 'Exported')
        if (moved._tag !== 'Exported') return
        // The current host answers every watch with the same owner-signed record, which names itself.
        yield* looped.answer({ status: 409, body: redirectBody(moved.bundle.host) })

        const rejected = yield* Effect.flip(firstPeerEvent(b, bob, resource))

        assert.strictEqual(rejected._tag, 'UnknownResource')
        assert.include(rejected._tag === 'UnknownResource' ? rejected.reason : '', 'moved more than 3 times')
        const watches = (yield* looped.seen).filter(path => path === '/federation/watch')
        assert.strictEqual(watches.length, 3, 'the redirect cap bounds the requests')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, one host standing in for a peer that never settles
  )
})
