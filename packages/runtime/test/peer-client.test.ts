import { assert, describe, it } from '@effect/vitest'
import type { KeyIdentity } from '@notrecode/runtime-contracts/services'
import { Effect, Option } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { makePeerClient, type DeclaredPeerClient } from '../src/peer-client.ts'

const identity: KeyIdentity = { did: 'did:key:z1', multibase: 'z1', seed: new Uint8Array(32), sign: () => Effect.succeed('') }
const plain = HttpClient.make(request => Effect.succeed(HttpClientResponse.fromWeb(request, new Response('plain'))))
const behindRelay = 'relays://relay.invalid/v1/rendezvous/one/did:key:z2/federation/call'

const textOf = (client: HttpClient.HttpClient, url: string) => Effect.flatMap(client.get(url), response => response.text)

/** What a client built over `declared` answers a plain peer, and how it refuses one behind a relay. */
const reach = (declared: Option.Option<DeclaredPeerClient>) =>
  Effect.gen(function* () {
    const client = yield* makePeerClient(Effect.succeed(declared))({ client: plain, identity })

    return { http: yield* textOf(client, 'http://peer.invalid/federation/call'), refused: yield* Effect.flip(textOf(client, behindRelay)) }
  }).pipe(Effect.scoped)

describe('the HTTP client of peer calls', () => {
  it.effect('without a plugin that declares one, a peer behind a relay fails naming the relay plugin and plain peers answer', () =>
    Effect.gen(function* () {
      const { http, refused } = yield* reach(Option.none())
      assert.strictEqual(http, 'plain')
      assert.strictEqual(refused._tag, 'HttpClientError')
      assert.include(refused.message, 'Install the relay plugin (notre plugins add @notrecode/relay)')
    }),
  )

  it.effect('a declared module that cannot be loaded leaves plain peers working too', () =>
    Effect.gen(function* () {
      const { http, refused } = yield* reach(Option.some({ plugin: 'relay', load: () => Promise.reject(new Error('gone')) }))
      assert.strictEqual(http, 'plain')
      assert.include(refused.message, 'Install the relay plugin')
    }),
  )

  it.effect('a declared module is loaded when the first client is built, and then answers every call', () =>
    Effect.gen(function* () {
      let loads = 0
      const relayed = HttpClient.make(request => Effect.succeed(HttpClientResponse.fromWeb(request, new Response('relayed'))))
      const make = makePeerClient(
        Effect.succeed(
          Option.some({
            plugin: 'relay',
            load: () => {
              loads += 1
              return Promise.resolve({ peerClient: () => Effect.succeed(relayed) })
            },
          }),
        ),
      )
      assert.strictEqual(loads, 0, 'providing the client loads nothing')
      assert.strictEqual(yield* textOf(yield* make({ client: plain, identity }), behindRelay), 'relayed')
      assert.strictEqual(loads, 1)
    }).pipe(Effect.scoped),
  )
})
