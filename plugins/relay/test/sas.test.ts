import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/runtime-contracts/key-identity'
import { Effect } from 'effect'
import { acceptClient, Bytes, relayCryptoLayer, sasOf, type SecureSession, startClient } from '../src/channel.ts'

const rendezvous = 'rendezvous-for-sas-tests-0001'

/** Crockford base32: no I, L, O or U, so a person reading a code aloud cannot swap it with 1, 0 or another letter. */
const crockford = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/

/** One handshake kept whole: both sides of it, as the two people comparing codes would hold them. */
const handshake = (options: { readonly rendezvous?: string } = {}) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const installation = yield* identities.generate
    const where = options.rendezvous ?? rendezvous
    const client = yield* startClient({ rendezvous: where, installationDid: installation.did, mode: 'resume' })
    const host = yield* acceptClient({
      hello: client.hello,
      rendezvous: where,
      identity: installation,
      pairingSecret: () => Effect.succeed(undefined),
    })
    const session = yield* client.finish(host.reply)

    return { installation, client: session, host: host.session }
  })

const recordOf = (session: SecureSession, text: string) =>
  Effect.gen(function* () {
    const records: Array<Uint8Array> = []
    yield* session.send(Bytes.fromText(text), record => Effect.sync(() => void records.push(record)))

    const [record] = records
    if (record === undefined) throw new Error('no record written')
    return record
  })

describe('relay match code (SAS)', () => {
  it.effect('both ends of one handshake read the same 8-character code', () =>
    Effect.gen(function* () {
      const { client, host } = yield* handshake()
      const ours = yield* sasOf(client.transcriptHash)
      const theirs = yield* sasOf(host.transcriptHash)
      assert.strictEqual(ours, theirs, 'the two screens must show one code, not two')
      assert.match(ours, crockford)
      assert.lengthOf(ours, 9, 'XXXX-XXXX')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('the code is derived from the transcript: the same hash always gives the same code, another gives another', () =>
    Effect.gen(function* () {
      const first = yield* handshake()
      const again = yield* sasOf(first.client.transcriptHash)
      assert.strictEqual(again, yield* sasOf(first.client.transcriptHash), 'a code is a pure function of the transcript')

      const second = yield* handshake()
      assert.notStrictEqual(second.client.transcriptHash, first.client.transcriptHash)
      assert.notStrictEqual(yield* sasOf(second.client.transcriptHash), yield* sasOf(first.client.transcriptHash), 'two pairings never show the same code')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('a relay that splices two handshakes gives the two sides two different codes, and no working session', () =>
    Effect.gen(function* () {
      // What a man in the middle does: it terminates each handshake separately, so the device holds the client half of
      // one and the installation the host half of another. Neither side chose either ephemeral key; the codes prove it.
      const device = yield* handshake()
      const installation = yield* handshake()
      const shownToDevice = yield* sasOf(device.client.transcriptHash)
      const shownToInstallation = yield* sasOf(installation.host.transcriptHash)
      assert.notStrictEqual(shownToDevice, shownToInstallation, 'a spliced handshake cannot make both screens agree')
      assert.match(shownToDevice, crockford)
      assert.match(shownToInstallation, crockford)

      // The spliced pair is not a session either: the installation's half cannot open the device's half's record.
      const error = yield* Effect.flip(installation.host.open(yield* recordOf(device.client, 'reach a permission prompt')))
      assert.strictEqual(error.reason, 'tampered')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )
})
