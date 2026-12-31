import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, Option } from 'effect'
import { Digest, Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { TestClock } from 'effect/testing'
import { relayCryptoLayer } from '../src/channel.ts'
import { decodeRelayFrame, encodeHostFrame, makeRelayHub, RelayCloseCodes, type RelayLimits, Rendezvous, rendezvousOf } from '../src/hub.ts'

const recordingPeer = () => {
  const sent: Array<string> = []
  const closed: Array<{ readonly code: number; readonly reason: string }> = []
  return { sent, closed, peer: { send: (text: string) => void sent.push(text), close: (code: number, reason: string) => void closed.push({ code, reason }) } }
}

const limits: RelayLimits = {
  maxFrameBytes: 512,
  maxClientsPerRoom: 2,
  maxBufferedBytes: 10,
  maxBufferedFrames: 256,
  maxPendingHosts: 4,
  authDeadline: Duration.seconds(10),
  messagesPerSecond: 1,
  burst: 3,
}

const keyPair = Effect.gen(function* () {
  const signature = yield* Signature.Signature
  const pair = yield* Effect.orDie(signature.generateKeyPair(Signature.ed25519))
  const publicKey = yield* Effect.orDie(Signature.toBytes(pair.publicKey))

  return { privateKey: pair.privateKey, publicKey, rendezvous: yield* rendezvousOf(publicKey) }
})

const challengeOf = (sent: ReadonlyArray<string>) => {
  const frame = Option.flatMap(Option.fromNullishOr(sent[0]), decodeRelayFrame)
  if (Option.isNone(frame) || frame.value._tag !== 'Challenge') throw new Error('no challenge')
  return frame.value.nonce
}

/** Answers a host's challenge with `signer`'s key on the `owner`'s rendezvous. */
const answerChallenge = (
  host: ReturnType<typeof recordingPeer>,
  connection: { readonly receive: (text: string) => Effect.Effect<void, never, Signature.Signature | Digest.Digest> },
  owner: Effect.Success<typeof keyPair>,
  signer = owner,
) =>
  Effect.gen(function* () {
    const signature = yield* Signature.Signature
    const sig = yield* Effect.orDie(signature.sign(signer.privateKey, Rendezvous.challengePayload(owner.rendezvous, challengeOf(host.sent))))
    yield* connection.receive(encodeHostFrame({ _tag: 'Auth', key: Base64Url.encode(signer.publicKey), sig: Base64Url.encode(sig) }))
  })

/** A host that answers its challenge with `signer`'s key on the `owner`'s rendezvous. */
const connectHost = (hub: ReturnType<typeof makeRelayHub>, owner: Effect.Success<typeof keyPair>, signer = owner) =>
  Effect.gen(function* () {
    const host = recordingPeer()
    const connection = yield* hub.connectHost(owner.rendezvous, host.peer)
    yield* answerChallenge(host, connection, owner, signer)

    return { host, connection }
  })

const openFrames = (sent: ReadonlyArray<string>) => sent.filter(text => text.includes('"Open"'))

describe('relay hub', () => {
  it.effect('lets only the holder of the installation key host its rendezvous', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const intruder = yield* keyPair
      const refused = yield* connectHost(hub, owner, intruder)
      assert.deepStrictEqual(refused.host.closed, [{ code: RelayCloseCodes.unauthorized, reason: 'host challenge failed' }])
      const accepted = yield* connectHost(hub, owner)
      assert.deepStrictEqual(accepted.host.closed, [])
      assert.include(accepted.host.sent[1] ?? '', 'Ready')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('buffers a client until the host arrives, within maxBufferedBytes', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const early = recordingPeer()
      const client = yield* hub.connectClient(owner.rendezvous, early.peer)
      if (Option.isNone(client)) throw new Error('refused')
      yield* client.value.receive('abcd')
      const { host } = yield* connectHost(hub, owner)
      assert.isTrue(host.sent.some(text => text.includes('"Open"')))
      assert.isTrue(host.sent.some(text => text.includes('"data":"abcd"')))

      const flood = recordingPeer()
      const other = makeRelayHub(limits)
      const waiting = yield* other.connectClient(owner.rendezvous, flood.peer)
      if (Option.isNone(waiting)) throw new Error('refused')
      yield* waiting.value.receive('123456')
      yield* waiting.value.receive('7890ab')
      assert.deepStrictEqual(
        flood.closed.map(close => close.code),
        [RelayCloseCodes.backlog],
      )
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.live('paces a peer past the rate limit instead of closing it, and closes a frame over the size cap', () =>
    Effect.gen(function* () {
      // 3 records in a burst, then 20/s: the fourth waits for its token on the loaded machine, but it always arrives.
      const hub = makeRelayHub({ ...limits, messagesPerSecond: 20 })
      const owner = yield* keyPair
      const { host } = yield* connectHost(hub, owner)
      const chatty = recordingPeer()
      const client = yield* hub.connectClient(owner.rendezvous, chatty.peer)
      if (Option.isNone(client)) throw new Error('refused')
      for (const text of ['a', 'b', 'c', 'd']) yield* client.value.receive(text)
      assert.deepStrictEqual(chatty.closed, [], 'a burst is paced, never closed')
      assert.deepStrictEqual(
        host.sent.flatMap(text => {
          const frame = decodeRelayFrame(text)
          return Option.isSome(frame) && frame.value._tag === 'Data' ? [frame.value.data] : []
        }),
        ['a', 'b', 'c', 'd'],
        'every record of the burst reaches the host, in order',
      )

      const large = recordingPeer()
      const second = yield* hub.connectClient(owner.rendezvous, large.peer)
      if (Option.isNone(second)) throw new Error('refused')
      yield* second.value.receive('x'.repeat(513))
      assert.deepStrictEqual(large.closed, [{ code: RelayCloseCodes.policy, reason: 'frame too large' }])

      const third = recordingPeer()
      assert.isTrue(Option.isNone(yield* hub.connectClient(owner.rendezvous, third.peer)))
      assert.deepStrictEqual(
        third.closed.map(close => close.code),
        [RelayCloseCodes.full],
      )
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('closes a host that never answers its challenge once authDeadline has passed', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const silent = recordingPeer()
      yield* hub.connectHost(owner.rendezvous, silent.peer)
      yield* TestClock.adjust(Duration.seconds(9))
      assert.deepStrictEqual(silent.closed, [], 'still inside the deadline')
      yield* TestClock.adjust(Duration.seconds(1))
      assert.deepStrictEqual(silent.closed, [{ code: RelayCloseCodes.unauthorized, reason: 'host challenge timed out' }])
      assert.strictEqual(yield* hub.rooms, 0, 'the timed-out host no longer holds its room')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('closes a host beyond maxPendingHosts with full, before it is challenged', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const waiting = [recordingPeer(), recordingPeer(), recordingPeer(), recordingPeer()]
      for (const host of waiting) yield* hub.connectHost(owner.rendezvous, host.peer)
      assert.isTrue(
        waiting.every(host => host.closed.length === 0),
        'the four pending hosts stay open',
      )

      const fifth = recordingPeer()
      yield* hub.connectHost(owner.rendezvous, fifth.peer)
      assert.deepStrictEqual(fifth.closed, [{ code: RelayCloseCodes.full, reason: 'this rendezvous has too many hosts waiting for their challenge' }])
      assert.deepStrictEqual(fifth.sent, [], 'the refused host gets no challenge')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('closes a client that waits in a room with no authenticated host past authDeadline', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const waiting = recordingPeer()
      assert.isTrue(Option.isSome(yield* hub.connectClient(owner.rendezvous, waiting.peer)))
      yield* TestClock.adjust(Duration.seconds(10))
      assert.deepStrictEqual(waiting.closed, [{ code: RelayCloseCodes.hostGone, reason: 'the installation is not connected' }])
      assert.strictEqual(yield* hub.rooms, 0)
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('keeps a waiting client when its host authenticates before the deadline', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const waiting = recordingPeer()
      assert.isTrue(Option.isSome(yield* hub.connectClient(owner.rendezvous, waiting.peer)))
      yield* connectHost(hub, owner)
      yield* TestClock.adjust(Duration.seconds(30))
      assert.deepStrictEqual(waiting.closed, [], 'the deadline was cancelled by the host')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('keeps the room of a host still answering its challenge, so later clients reach it', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const host = recordingPeer()
      const pending = yield* hub.connectHost(owner.rendezvous, host.peer)
      const leaving = yield* hub.connectClient(owner.rendezvous, recordingPeer().peer)
      if (Option.isNone(leaving)) throw new Error('refused')
      yield* leaving.value.closed

      yield* answerChallenge(host, pending, owner)
      assert.include(host.sent.at(-1) ?? '', 'Ready')
      const later = yield* hub.connectClient(owner.rendezvous, recordingPeer().peer)
      assert.isTrue(Option.isSome(later))
      assert.strictEqual(openFrames(host.sent).length, 1, 'the host hears about the client that arrived after it authenticated')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('closes a client whose backlog holds maxBufferedFrames frames, empty ones included', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub({ ...limits, maxBufferedBytes: 1_000, maxBufferedFrames: 2, burst: 10 })
      const owner = yield* keyPair
      const early = recordingPeer()
      const client = yield* hub.connectClient(owner.rendezvous, early.peer)
      if (Option.isNone(client)) throw new Error('refused')
      yield* client.value.receive('')
      yield* client.value.receive('')
      assert.deepStrictEqual(early.closed, [], 'two frames fit')
      yield* client.value.receive('')
      assert.deepStrictEqual(early.closed, [{ code: RelayCloseCodes.backlog, reason: 'the installation is offline and the buffer is full' }])
    }).pipe(Effect.provide(relayCryptoLayer)),
  )
})
