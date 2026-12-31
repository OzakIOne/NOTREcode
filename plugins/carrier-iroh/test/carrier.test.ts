import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { relayCryptoLayer } from '@notrecode/relay'
import { Bytes, ChannelMessages, ClientAuth, HostAuth, acceptClient, sasOf } from '@notrecode/relay/channel'
import { openChannel } from '@notrecode/relay/client'
import { Deferred, Duration, Effect, Exit, Fiber, Option, Schema } from 'effect'
import { IrohCarrier, irohCarrierLayer, maxRecordBytes } from '../src/carrier.ts'
import { IrohOptions, relaySettingOf } from '../src/config.ts'
import { IrohEndpoints } from '../src/endpoint.ts'
import { endpointBytesOfDid } from '../src/identity.ts'
import { loadIroh } from '../src/native.ts'
import { carrierIrohPlugin } from '../src/plugin.ts'

/**
 * The iroh carrier: two in-process endpoints, both with relays disabled (`iroh.relays: []`), running the relay channel's
 * real handshake (`acceptClient` / `openChannel`) and an encrypted record over one 2-byte-framed bi-stream. The match
 * code is derived on both sides from the carrier's records, and each side reports the path its records take.
 *
 * A platform with no prebuilt binding (Intel Macs) skips the transport tests, as the iroh PoC's tests did, and the
 * unavailable test still proves the fallback: the carrier reports `IrohUnavailable` instead of crashing the process.
 */

/** Both endpoints stay on loopback and use no relay, so a test run never reaches n0 or any other third party. */
const offline: IrohOptions = { relays: [], bindAddr: '127.0.0.1:0' }

/** The binding, or its absence said once: every transport test skips on a platform without a prebuild. */
const loaded = await Effect.runPromise(Effect.exit(Effect.promise(loadIroh)))
const iroh = Exit.isSuccess(loaded) ? loaded.value : undefined
const absent = iroh === undefined ? 'this platform has no @number0/iroh prebuild (macOS Intel, plan §10.7), so the iroh carrier is skipped' : false

/** The binding this platform has; only reachable inside `skipIf(absent)`, where it exists. */
const binding = () => {
  if (iroh === undefined) throw new Error('no @number0/iroh binding on this platform')
  return iroh
}

const offlineCarriers = () => ({ settings: offline, load: async () => binding() })

describe.skipIf(absent)('iroh carrier', () => {
  it.live(
    'runs the handshake, the match code and an encrypted record over two offline endpoints',
    () =>
      Effect.gen(function* () {
        const carriers = { ...(yield* IrohCarrier) }
        const identities = yield* KeyIdentities
        const installation = yield* identities.generate
        const device = yield* identities.generate
        const secret = new Uint8Array(32).fill(9)
        const rendezvous = 'iroh-carrier-test-0001'

        const listening = yield* carriers.listen({ identity: installation })
        // One key, two encodings: the endpoint the offer points at is the key its did:key embeds.
        assert.deepStrictEqual(
          endpointBytesOfDid(listening.reach.did),
          new Uint8Array(binding().SecretKey.fromBytes(Array.from(installation.seed)).public().toBytes()),
        )
        assert.isNull(listening.reach.relayUrl, 'relays: [] leaves the endpoint without a home relay')
        assert.isAbove(listening.reach.addresses.length, 0, 'the reach carries the bound address a peer dials')

        const accepted = yield* Effect.forkScoped(listening.accept)
        const client = yield* carriers.dial({ identity: device, did: listening.reach.did, addresses: listening.reach.addresses })
        const host = yield* Fiber.join(accepted)

        // The host side, exactly as `serveDevice` runs it: accept the hello, sign the transcript, verify the device.
        const hostSide = yield* Effect.forkScoped(
          Effect.gen(function* () {
            const accepted = yield* acceptClient({
              hello: yield* host.receive,
              rendezvous,
              identity: installation,
              pairingSecret: () => Effect.succeed(secret),
            })
            yield* host.send(accepted.reply)
            const sas = yield* sasOf(accepted.session.transcriptHash)
            const auth = yield* Effect.flatMap(Effect.flatMap(host.receive, accepted.session.open), ChannelMessages.decode(ClientAuth))
            const proven = yield* identities.verify({
              did: auth.device,
              payload: ChannelMessages.devicePayload(accepted.session.transcriptHash),
              signature: auth.sig,
            })
            const answer: HostAuth = { _tag: 'Paired', deviceId: 'dev_iroh', token: 'mrt_iroh', installation: installation.did, sas }
            yield* accepted.session.send(ChannelMessages.encode(HostAuth, answer), record => host.send(record))

            return { session: accepted.session, sas, proven }
          }),
        )

        const channel = yield* openChannel({
          carrier: client,
          rendezvous,
          installation: installation.did,
          mode: 'pair',
          pairing: { id: 'p_iroh', secret },
        })

        yield* channel.send(
          ChannelMessages.encode(ClientAuth, {
            _tag: 'Pair',
            device: device.did,
            name: 'helper',
            sig: yield* device.sign(ChannelMessages.devicePayload(channel.session.transcriptHash)),
          }),
        )
        const answer = yield* Effect.flatMap(channel.next, ChannelMessages.decode(HostAuth))
        const served = yield* Fiber.join(hostSide)

        assert.strictEqual(answer._tag, 'Paired')
        assert.strictEqual(answer._tag === 'Paired' ? answer.sas : '', served.sas, 'both sides derive one match code')
        assert.isTrue(served.proven, 'the device proof verifies over the iroh carrier')

        yield* channel.send(Bytes.fromText('hello host'))
        assert.strictEqual(Bytes.toText(yield* Effect.flatMap(host.receive, served.session.open)), 'hello host')
        yield* served.session.send(Bytes.fromText('hello helper'), record => host.send(record))
        assert.strictEqual(Bytes.toText(yield* channel.next), 'hello helper')

        // 2-byte framing: a record past the header's bound is refused instead of silently truncated.
        const oversized = yield* Effect.exit(client.send(new Uint8Array(maxRecordBytes + 1)))
        assert.isTrue(Exit.isFailure(oversized))
        assert.strictEqual(
          Exit.isSuccess(oversized)
            ? ''
            : Exit.findErrorOption(oversized).pipe(
                Option.map(error => error._tag),
                Option.getOrElse(() => ''),
              ),
          'CarrierWriteFailed',
        )

        // Offered and accepting sides both report the path their records take; neither is the relay.
        assert.strictEqual(client.path.kind, 'iroh-direct')
        assert.strictEqual(host.path.kind, 'iroh-direct')
        assert.isFalse(client.path.kind === 'iroh-relayed' || host.path.kind === 'iroh-relayed')
        assert.isAbove(client.path.via.length, 0, 'the direct path names the address it goes through')
        assert.isAbove(host.path.via.length, 0)
      }).pipe(Effect.provide(irohCarrierLayer(offlineCarriers())), Effect.provide(relayCryptoLayer)),
    // Two QUIC binds, a connect and a handshake on a machine running many workspaces: the 2 s default is not this budget.
    { timeout: 20_000 },
  )

  // A real QUIC bind and a real bounded wait: `it.live` so the clock advances, as the transport test above.
  it.live('never configures a relay, so it can never contact n0, when iroh.relays is []', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const identity = yield* identities.generate
      const i = binding()
      const endpoint = (yield* IrohEndpoints.bind({ iroh: i, identity, settings: offline })).endpoint

      // Structural: the mode applied is `disabled`, whose relay map is empty; `n0` is only chosen when `relays` is unset.
      assert.strictEqual(relaySettingOf(offline), 'off')
      assert.isTrue(IrohEndpoints.relayModeOf(i, 'off').relayMap().isEmpty())
      assert.isAbove(IrohEndpoints.relayModeOf(i, 'n0').relayMap().urls().length, 0, 'unset relays is the n0 map')
      assert.isNull(endpoint.addr().relayUrl(), 'no home relay is configured')

      // Live: no relay is ever announced and no relay/net-report/lookup counter moves. A leaked n0 mode would announce a
      // home relay (or count a failed attempt) within this window, so this is a bounded observation of an absence.
      const announced = yield* Deferred.make<ReadonlyArray<string>>()
      const reported = yield* Deferred.make<ReadonlyArray<string> | null>()
      const watch = endpoint.watchHomeRelay(urls => {
        Deferred.doneUnsafe(reported, Effect.succeed(urls))
        if (urls !== null && urls.length > 0) Deferred.doneUnsafe(announced, Effect.succeed(urls))
      })
      const first = yield* Deferred.await(reported).pipe(Effect.timeoutOption(Duration.millis(400)))
      if (Option.isSome(first)) assert.isTrue(first.value === null || first.value.length === 0, `no relay was configured: ${JSON.stringify(first.value)}`)
      const leaked = yield* Deferred.await(announced).pipe(
        Effect.timeoutOption(Duration.millis(600)),
        Effect.map(urls => Option.isSome(urls) && urls.value.length > 0),
      )
      yield* Effect.promise(() => watch.stop())
      assert.isFalse(leaked, 'relays disabled, so no home relay may appear after the bind')

      const stats = endpoint.stats()
      for (const counter of [
        'socket:relay_conns_success',
        'socket:relay_conns_failed',
        'socket:send_relay',
        'socket:recv_data_relay',
        'address_lookup:lookups',
        'net_report:reports',
      ]) {
        assert.strictEqual(stats[counter]?.value, 0, `${counter} must stay 0 with relays disabled`)
      }
    }).pipe(Effect.provide(relayCryptoLayer)),
  )
})

describe('iroh availability', () => {
  it.effect('reports the carrier unavailable instead of crashing where no binding is published', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const identity = yield* identities.generate
      const carriers = { ...(yield* IrohCarrier) }

      assert.isFalse(yield* carriers.available)
      const refused = yield* Effect.exit(carriers.dial({ identity, did: identity.did }))
      assert.isTrue(Exit.isFailure(refused))
      // The typed refusal is what the path ladder reads to fall back; a defect would stop the whole generation instead.
      assert.strictEqual(
        Exit.isSuccess(refused)
          ? ''
          : Exit.findErrorOption(refused).pipe(
              Option.map(error => error._tag),
              Option.getOrElse(() => ''),
            ),
        'IrohUnavailable',
      )
      yield* Effect.logDebug('iroh carrier unavailable, the path ladder falls back to LAN direct and the relay')
    }).pipe(Effect.provide(irohCarrierLayer({ settings: offline, load: async () => undefined })), Effect.provide(relayCryptoLayer)),
  )

  it.effect('is absent from the context until a plugin provides it', () =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* Effect.serviceOption(IrohCarrier)), 'no layer, no carrier: consumers fall back')
    }),
  )

  it.effect('provides the configured carrier to consumers through its layer', () =>
    Effect.gen(function* () {
      const carriers = yield* IrohCarrier
      assert.strictEqual(carriers.settings.relays, 'off')
      assert.strictEqual(carriers.settings.bindAddr, '127.0.0.1:0')
    }).pipe(Effect.provide(irohCarrierLayer({ settings: offline, load: async () => undefined }))),
  )
})

describe('did:key to endpoint id', () => {
  it.effect('decodes the Ed25519 key a did:key embeds, and refuses anything else', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const identity = yield* identities.generate
      const decoded = endpointBytesOfDid(identity.did)
      assert.isDefined(decoded)
      assert.strictEqual(decoded?.length, 32)
      assert.isUndefined(endpointBytesOfDid('did:web:example.com'))
      assert.isUndefined(endpointBytesOfDid('did:key:znotbase58'))
      assert.isUndefined(endpointBytesOfDid(`${identity.did.slice(0, -4)}????`), 'base58 has no such characters')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )
})

describe('configuration', () => {
  it.effect('unset relays is n0, [] is none, and a list names a self-hosted relay', () =>
    Effect.sync(() => {
      assert.strictEqual(relaySettingOf({}), 'n0')
      assert.strictEqual(relaySettingOf({ relays: [] }), 'off')
      assert.deepStrictEqual(relaySettingOf({ relays: ['https://relay.example.com'] }), { urls: ['https://relay.example.com'] })
    }),
  )

  it.effect('refuses a relay URL that is not http(s), so a typo cannot silently mean n0', () =>
    Effect.gen(function* () {
      assert.isTrue(Exit.isFailure(yield* Effect.exit(Schema.decodeUnknownEffect(IrohOptions)({ relays: ['relay.example.com'] }))))
    }),
  )
})

describe('plugin entry', () => {
  it.effect('loads without binding an endpoint and contributes nothing', () =>
    Effect.gen(function* () {
      const plugin = carrierIrohPlugin({ relays: [] })
      assert.strictEqual(plugin.id, 'carrier-iroh')
      assert.deepStrictEqual(yield* Effect.scoped(plugin.setup), [], 'the carrier is a service, not an operation')
    }),
  )
})
