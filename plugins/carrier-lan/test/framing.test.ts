import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { Bytes, relayCryptoLayer } from '@notrecode/relay/channel'
import { Effect, Fiber, Layer } from 'effect'
import { openBytes } from '../src/bytes.ts'
import { prefacePayload } from '../src/preface.ts'
import { makeLanCarrier } from '../src/carrier.ts'

/** A loopback listener on one machine: the LAN path without a network, which is what a test can drive. */
const loopback = { bindAddr: '127.0.0.1:0' }

const rendezvous = 'lan-test'
const environment = Layer.mergeAll(NodeServices.layer, relayCryptoLayer)

describe('LAN carrier', () => {
  it.live('refuses a listener whose signing key differs from the DID in the offer', () =>
    Effect.gen(function* () {
      const carriers = makeLanCarrier(loopback)
      const identities = yield* KeyIdentities
      const expected = yield* identities.generate
      const other = yield* identities.generate
      const listening = yield* carriers.listen({ identity: other, rendezvous })
      const error = yield* Effect.flip(carriers.dial({ installation: expected.did, rendezvous, reach: listening.reach }))
      assert.include(error.message, 'did not prove')
    }).pipe(Effect.provide(environment)),
  )

  it.live('refuses a real installation signature replayed under a different nonce', () =>
    Effect.gen(function* () {
      const identity = yield* (yield* KeyIdentities).generate
      const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
      if (server.address._tag !== 'InetAddressV4') return yield* Effect.die(new Error('expected loopback IPv4'))
      const address = `127.0.0.1:${server.address.port}`
      const payload = prefacePayload({ installation: identity.did, rendezvous, challenge: { nonce: 'AAAAAAAAAAAAAAAAAAAAAA', address } })
      const signature = yield* identity.sign(payload)
      yield* server
        .run(socket =>
          Effect.gen(function* () {
            const bytes = yield* openBytes(socket)
            yield* bytes.pull
            const writer = yield* socket.writer
            yield* writer.write(Bytes.fromText(`${JSON.stringify({ signature })}\n`))
            yield* bytes.closed
          }).pipe(Effect.scoped),
        )
        .pipe(Effect.forkScoped)
      const error = yield* Effect.flip(makeLanCarrier(loopback).dial({ installation: identity.did, rendezvous, reach: { addresses: [address] } }))
      assert.include(error.message, 'did not prove')
    }).pipe(Effect.provide(environment)),
  )

  it.live('caps unfinished prefaces from the same remote IP, regardless of TCP source port', () =>
    Effect.gen(function* () {
      const identity = yield* (yield* KeyIdentities).generate
      const carriers = makeLanCarrier({ ...loopback, dialTimeoutMs: 10_000 })
      const listening = yield* carriers.listen({ identity, rendezvous })
      const via = listening.reach.addresses[0]
      if (via === undefined) return yield* Effect.die(new Error('expected a loopback address'))
      const openIncomplete = Effect.gen(function* () {
        const socket = yield* NodeSocket.makeNet({ host: '127.0.0.1', port: Number(via.slice(via.lastIndexOf(':') + 1)) })
        const bytes = yield* openBytes(socket)
        const writer = yield* socket.writer
        yield* writer.write(Bytes.fromText('{'))

        return { bytes, writer }
      })
      const first = yield* openIncomplete
      yield* Effect.repeat(openIncomplete, { times: 2 })
      const dial = carriers.dial({ installation: identity.did, rendezvous, reach: listening.reach })
      const rejected = yield* Effect.flip(Effect.scoped(dial))
      assert.include(rejected.message, 'closed during the preface', 'a fifth connection from this IP is refused')

      yield* first.writer.write(Bytes.fromText('}\n'))
      yield* first.bytes.closed
      const client = yield* dial
      assert.strictEqual(client.path.kind, 'lan', 'rejecting a malformed preface frees its slot')
    }).pipe(Effect.provide(environment)),
  )

  it.live('runs over loopback using only the pinned DID on the dialer, with records both ways', () =>
    Effect.gen(function* () {
      const carriers = makeLanCarrier(loopback)
      const identities = yield* KeyIdentities
      const installation = yield* identities.generate
      const listening = yield* carriers.listen({ identity: installation, rendezvous })
      assert.strictEqual(
        listening.reach.addresses[0],
        `127.0.0.1:${listening.reach.addresses[0]?.split(':')[1]}`,
        'loopback comes first: two installations on one machine',
      )
      assert.isTrue(
        listening.reach.addresses.every(address => /^\[[^\]]+\]:\d+$/u.test(address) || /^[^:]+:\d+$/u.test(address)),
        'every candidate is host:port',
      )
      const accepted = yield* Effect.forkIn(listening.accept, yield* Effect.scope)
      const client = yield* carriers.dial({ installation: installation.did, rendezvous, reach: listening.reach })
      const host = yield* Fiber.join(accepted)
      assert.strictEqual(client.path.kind, 'lan')
      assert.strictEqual(host.path.kind, 'lan')

      yield* client.send(Bytes.fromText('hello over the LAN'))
      assert.strictEqual(Bytes.toText(yield* host.receive), 'hello over the LAN', 'the listener proves the key, then the records flow')
      yield* host.send(Bytes.fromText('and back'))
      assert.strictEqual(Bytes.toText(yield* client.receive), 'and back')
      assert.isDefined(host.close)
      yield* host.close ?? Effect.void
      yield* Effect.flip(client.receive)
    }).pipe(Effect.provide(environment)),
  )
})
