import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { makeKernel } from '@notrecode/kernel/kernel'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ClientFrame, ServerFrame } from '@notrecode/transport'
import { Cause, Deferred, Effect, Fiber, FileSystem, Layer, Path, PubSub, Queue, Ref, Schema, Stream } from 'effect'
import { Base64Url } from 'effect/encoding'
import { Socket } from 'effect/socket'
import { SqlClient } from 'effect/sql'
import { acceptClient, Bytes, ChannelMessages, ClientAuth, HostAuth, relayCryptoLayer, sasOf } from '../src/channel.ts'
import { type Carrier, CarrierClosed, type CarrierPath } from '@notrecode/runtime-contracts/relay-carrier'
import { openChannel } from '../src/client.ts'
import { relayServe, relayStatus } from '../src/contracts.ts'
import type { HostToRelay } from '../src/hub.ts'
import { DeviceCarrier } from '../src/host.ts'
import { serveRelay } from '../src/node.ts'
import { relayPlugin } from '../src/plugin.ts'
import { makeDeviceStore, migrations } from '../src/store.ts'

/**
 * The carrier seam: the end-to-end channel (`channel.ts`) must run over any pair of carriers, the relay WebSocket being
 * the first implementation. These tests run the real client (`openChannel`) and the real host (`DeviceCarrier.serve`)
 * over in-memory carriers, so the handshake, the match code and the encrypted transport stop depending on a socket.
 */

const rendezvous = 'memory-carrier-test-0001'

/** What an in-memory carrier reports; the relay reports its own URL under the same shape. */
const memoryPath: CarrierPath = { kind: 'relay', via: 'memory://relay.test' }

/** A pair of carriers over two queues: the same records, no socket and no relay process. */
const memoryCarriers = Effect.gen(function* () {
  const toHost = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const toClient = yield* Queue.unbounded<Uint8Array, Cause.Done>()

  const carrier = (incoming: Queue.Queue<Uint8Array, Cause.Done>, outgoing: Queue.Queue<Uint8Array, Cause.Done>): Carrier => ({
    path: memoryPath,
    receive: Queue.take(incoming).pipe(Effect.catchTag('Done', () => Effect.fail(new CarrierClosed({ code: 1000, reason: 'closed' })))),
    send: record => Queue.offer(outgoing, record).pipe(Effect.asVoid),
  })
  return { client: carrier(toClient, toHost), host: carrier(toHost, toClient) }
})

const decodeServerFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerFrame))
const encodeClientFrame = Schema.encodeSync(Schema.fromJsonString(ClientFrame))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

describe('relay carrier', () => {
  it.effect('moves records in and out of the relay frames, and says how they travel', () =>
    Effect.gen(function* () {
      const frames = yield* Queue.unbounded<string, Cause.Done>()
      const mailbox = { frames, bytes: 0, limit: 64 * 1024 }
      const sent: Array<HostToRelay> = []
      const carrier = DeviceCarrier.fromRelay({
        client: 'c1',
        path: memoryPath,
        mailbox,
        send: frame =>
          Effect.sync(() => {
            sent.push(frame)
          }),
      })
      assert.deepStrictEqual(carrier.path, memoryPath)

      const record = Uint8Array.from([1, 2, 3])
      yield* Queue.offer(frames, Base64Url.encode(record))
      mailbox.bytes += Base64Url.encode(record).length
      assert.deepStrictEqual(yield* carrier.receive, record)
      assert.strictEqual(mailbox.bytes, 0, 'a frame taken out no longer counts against the mailbox')

      yield* carrier.send(record)
      assert.deepStrictEqual(sent, [{ _tag: 'Data', client: 'c1', data: Base64Url.encode(record) }])

      yield* Queue.offer(frames, 'not-a-base64url-frame!')
      const malformed = yield* Effect.flip(carrier.receive)
      assert.strictEqual(malformed._tag, 'CarrierMalformed')

      yield* Queue.end(frames)
      const closed = yield* Effect.flip(carrier.receive)
      assert.strictEqual(closed._tag, 'CarrierClosed')
      assert.strictEqual(closed._tag === 'CarrierClosed' ? closed.code : 0, 1000)
    }),
  )

  it.effect('runs the handshake, the match code and encrypted records over a carrier pair', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const installation = yield* identities.generate
      const device = yield* identities.generate
      const carriers = yield* memoryCarriers
      const secret = new Uint8Array(32).fill(9)

      // The host side, exactly as `serveDevice` runs it: accept the hello, sign the transcript, verify the device.
      const host = yield* Effect.forkScoped(
        Effect.gen(function* () {
          const accepted = yield* acceptClient({
            hello: yield* carriers.host.receive,
            rendezvous,
            identity: installation,
            pairingSecret: () => Effect.succeed(secret),
          })
          yield* carriers.host.send(accepted.reply)
          const sas = yield* sasOf(accepted.session.transcriptHash)
          const auth = yield* Effect.flatMap(Effect.flatMap(carriers.host.receive, accepted.session.open), ChannelMessages.decode(ClientAuth))
          const proven = yield* identities.verify({
            did: auth.device,
            payload: ChannelMessages.devicePayload(accepted.session.transcriptHash),
            signature: auth.sig,
          })
          const answer: HostAuth = { _tag: 'Paired', deviceId: 'dev_memory', token: 'mrt_memory', installation: installation.did, sas }
          yield* accepted.session.send(ChannelMessages.encode(HostAuth, answer), record => carriers.host.send(record))

          return { session: accepted.session, sas, proven }
        }),
      )

      const channel = yield* openChannel({
        carrier: carriers.client,
        rendezvous,
        installation: installation.did,
        mode: 'pair',
        pairing: { id: 'p_memory', secret },
      })
      assert.deepStrictEqual(channel.path, memoryPath, 'the client reports the carrier path')

      yield* channel.send(
        ChannelMessages.encode(ClientAuth, {
          _tag: 'Pair',
          device: device.did,
          name: 'phone',
          sig: yield* device.sign(ChannelMessages.devicePayload(channel.session.transcriptHash)),
        }),
      )
      const answer = yield* Effect.flatMap(channel.next, ChannelMessages.decode(HostAuth))
      const served = yield* Fiber.join(host)

      assert.strictEqual(answer._tag, 'Paired')
      assert.strictEqual(answer._tag === 'Paired' ? answer.sas : '', served.sas, 'both sides derive one match code')
      assert.strictEqual(served.sas, yield* sasOf(channel.session.transcriptHash))
      assert.isTrue(served.proven)

      yield* channel.send(Bytes.fromText('hello host'))
      assert.strictEqual(Bytes.toText(yield* Effect.flatMap(carriers.host.receive, served.session.open)), 'hello host')
      yield* served.session.send(Bytes.fromText('hello device'), record => carriers.host.send(record))
      assert.strictEqual(Bytes.toText(yield* channel.next), 'hello device')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  // Real SQLite, X25519/HKDF/AES-GCM/Ed25519 on WebCrypto and one transport round trip: a few handshakes, not real time.
  it.live(
    'serves a pairing and the encrypted transport over an in-memory carrier',
    () =>
      provided(
        Effect.gen(function* () {
          const identities = yield* KeyIdentities
          const installation = yield* identities.generate
          const device = yield* identities.generate
          const store = makeDeviceStore(yield* SqlClient.SqlClient)
          yield* migrate({ plugin: 'relay', migrations })
          const kernel = yield* makeKernel([])
          const revoked = yield* PubSub.unbounded<string>()
          const sessions = yield* Ref.make(0)
          const hostOptions = {
            relay: 'memory://relay.test',
            identity: installation,
            store,
            exposureOf: () => new Set<string>(),
            revoked,
            sessions,
            kernel,
            client: 'c1',
            rendezvous,
          }

          // One pairing, held for confirmation so the match code is compared where both people see it.
          const pending = yield* store.createPairing({ expose: [], ttlMs: 60_000, approve: false, confirm: true })
          const secret = Bytes.fromBase64Url(pending.secret)
          if (secret === undefined) throw new Error('the pairing secret is not base64url')
          const pairedReport = yield* Deferred.make<{ readonly sas: string; readonly path: CarrierPath }>()
          const carriers = yield* memoryCarriers
          yield* DeviceCarrier.serve({
            ...hostOptions,
            carrier: carriers.host,
            paired: (paired, path) => Deferred.succeed(pairedReport, { sas: paired.sas ?? '', path }),
          }).pipe(Effect.ignore, Effect.forkScoped)

          const channel = yield* openChannel({
            carrier: carriers.client,
            rendezvous,
            installation: installation.did,
            mode: 'pair',
            pairing: { id: pending.id, secret },
          })
          yield* channel.send(
            ChannelMessages.encode(ClientAuth, {
              _tag: 'Pair',
              device: device.did,
              name: 'phone',
              sig: yield* device.sign(ChannelMessages.devicePayload(channel.session.transcriptHash)),
            }),
          )
          const answer = yield* Effect.flatMap(channel.next, ChannelMessages.decode(HostAuth))
          assert.strictEqual(answer._tag, 'Paired')
          const paired = answer._tag === 'Paired' ? answer : undefined
          if (paired === undefined) return
          const report = yield* Deferred.await(pairedReport)
          assert.strictEqual(report.sas, paired.sas, 'the host reports the match code the device shows')
          assert.deepStrictEqual(report.path, memoryPath, 'the host reports the carrier path')
          assert.strictEqual((yield* store.byId(paired.deviceId))?.sas, paired.sas)
          assert.deepStrictEqual(channel.path, carriers.client.path)

          // The owner compares the code and confirms: the device reaches the transport from its next handshake.
          yield* store.confirm(paired.deviceId)
          const resumedCarriers = yield* memoryCarriers
          yield* DeviceCarrier.serve({ ...hostOptions, carrier: resumedCarriers.host }).pipe(Effect.ignore, Effect.forkScoped)

          const resumed = yield* openChannel({
            carrier: resumedCarriers.client,
            rendezvous,
            installation: installation.did,
            mode: 'resume',
          })
          yield* resumed.send(
            ChannelMessages.encode(ClientAuth, {
              _tag: 'Resume',
              device: device.did,
              sig: yield* device.sign(ChannelMessages.devicePayload(resumed.session.transcriptHash)),
            }),
          )
          const resumedAnswer = yield* Effect.flatMap(resumed.next, ChannelMessages.decode(HostAuth))
          assert.strictEqual(resumedAnswer._tag, 'Resumed')

          yield* resumed.send(Bytes.fromText(encodeClientFrame({ _tag: 'Hello', token: paired.token })))
          const welcome = yield* Effect.flatMap(resumed.next, bytes => decodeServerFrame(Bytes.toText(bytes)))
          assert.strictEqual(welcome._tag, 'Welcome')
          assert.strictEqual(welcome._tag === 'Welcome' ? welcome.participant.id : '', device.did)
        }),
      ),
    10_000,
  )

  // A loopback relay, a real kernel and the outbound host connection: the path a person reads in `notre relay status`.
  it.live(
    'relay.status reports the path of the live connection',
    () =>
      provided(
        Effect.gen(function* () {
          const relay = yield* serveRelay({})
          const kernel = yield* makeKernel([relayPlugin({ url: relay.wsUrl, appUrl: 'https://app.notrecode.test/' })])
          const connected = yield* Deferred.make<CarrierPath>()
          yield* kernel.stream(relayServe, {}).pipe(
            Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, event.path) : Effect.void)),
            Effect.forkScoped,
          )
          assert.deepStrictEqual(yield* Deferred.await(connected), { kind: 'relay', via: relay.wsUrl })
          assert.deepStrictEqual((yield* kernel.invoke(relayStatus, {})).path, { kind: 'relay', via: relay.wsUrl })
        }),
      ),
    10_000,
  )
})
