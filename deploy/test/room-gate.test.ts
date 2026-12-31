import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { roomGate } from '../src/room-gate.ts'
import worker from '../src/worker.ts'

/**
 * The per-address limit in front of a relay room: a caller over its minute gets one 429 and the room is never reached.
 * The limiter stands in for the Cloudflare binding, the same way `apps/work-service/test/throttle.test.ts` does.
 */

/** A rate limit binding that allows `allowed` requests per key, and remembers every key it was asked about. */
const limiterOf = (allowed: number) => {
  const asked: string[] = []
  const counts = new Map<string, number>()

  return {
    asked,
    limit: async ({ key }: { readonly key: string }) => {
      asked.push(key)
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)

      return { success: count <= allowed }
    },
  }
}

const rendezvous = 'https://relay.example/v1/rendezvous/abcdefghijklmnop'

const requestFrom = (address: string | undefined, url = rendezvous) =>
  new Request(url, { headers: address === undefined ? {} : { 'cf-connecting-ip': address } })

/** A relay or thread namespace that counts the objects it is asked for, and answers each with its own text. */
const namespaceOf = (answer: string) => {
  const asked: string[] = []

  return {
    asked,
    getByName: (name: string) => {
      asked.push(name)

      return { fetch: async () => new Response(answer) }
    },
  }
}

describe('the room gate in front of a relay room', () => {
  it('refuses an address that spent its minute with one 429, and says so', async () => {
    const limiter = limiterOf(1)
    const first = await roomGate(requestFrom('203.0.113.7'), limiter)
    assert.isUndefined(first, 'the first in the minute passes')

    const refused = await roomGate(requestFrom('203.0.113.7'), limiter)
    assert.instanceOf(refused, Response)
    assert.strictEqual(refused?.status, 429)
    assert.deepStrictEqual(await refused?.json(), {
      message: 'Too many connections from this address.',
      hint: 'Wait a minute, then pair again.',
    })
  })

  it('lets another address through while one is refused', async () => {
    const limiter = limiterOf(1)
    await roomGate(requestFrom('203.0.113.7'), limiter)

    assert.isUndefined(await roomGate(requestFrom('203.0.113.8'), limiter), 'another address has its own minute')
    assert.deepStrictEqual(limiter.asked, ['203.0.113.7', '203.0.113.8'])
  })

  it('lets a request with no address through uncounted', async () => {
    const limiter = limiterOf(0)

    assert.isUndefined(await roomGate(requestFrom(undefined), limiter), 'no cf-connecting-ip, nothing to count')
    assert.deepStrictEqual(limiter.asked, [], 'the limiter is not called')
  })

  it('lets everything through where no limiter is bound, as in a local run', async () => {
    assert.isUndefined(await roomGate(requestFrom('203.0.113.7'), undefined))
  })

  it.effect('the worker answers a refused address before the relay room is reached', () =>
    Effect.promise(async () => {
      const relay = namespaceOf('room')
      const threads = namespaceOf('threads')
      const env = { THREADS: threads, RELAY: relay, NOTRECODE_TOKEN: 'token', ROOM_THROTTLE: limiterOf(0) }

      const response = await worker.fetch(requestFrom('203.0.113.7'), env)

      assert.strictEqual(response.status, 429)
      assert.deepStrictEqual(relay.asked, [], 'the room is never asked for')
      assert.deepStrictEqual(threads.asked, [], 'and the installation object is not used for a rendezvous either')
    }),
  )

  it.effect('the worker leaves every other route unchanged, limited or not', () =>
    Effect.promise(async () => {
      const relay = namespaceOf('room')
      const threads = namespaceOf('threads')
      const env = { THREADS: threads, RELAY: relay, NOTRECODE_TOKEN: 'token', ROOM_THROTTLE: limiterOf(0) }

      const response = await worker.fetch(requestFrom('203.0.113.7', 'https://relay.example/health'), env)

      assert.strictEqual(response.status, 200)
      assert.strictEqual(await response.text(), 'threads')
      assert.deepStrictEqual(relay.asked, [])
      assert.deepStrictEqual(threads.asked, ['default'])
    }),
  )

  it.effect('the worker counts every other route per address before an installation object is woken', () =>
    Effect.promise(async () => {
      const threads = namespaceOf('threads')
      const env = { THREADS: threads, NOTRECODE_TOKEN: 'token', REQUEST_THROTTLE: limiterOf(0) }

      const response = await worker.fetch(requestFrom('203.0.113.7', 'https://relay.example/health'), env)

      assert.strictEqual(response.status, 429)
      assert.deepStrictEqual(threads.asked, [], 'the object is never woken')
    }),
  )
})

describe('the installations a deployment serves', () => {
  const named = (installation: string | undefined) =>
    new Request('https://worker.example/health', { headers: installation === undefined ? {} : { 'x-notrecode-installation': installation } })

  it.effect('answers 404 for an installation it does not serve, before any object exists', () =>
    Effect.promise(async () => {
      const threads = namespaceOf('threads')

      const response = await worker.fetch(named('made-up'), { THREADS: threads, NOTRECODE_TOKEN: 'token' })

      assert.strictEqual(response.status, 404)
      assert.deepStrictEqual(threads.asked, [], 'no object is created for a made-up name')
    }),
  )

  it.effect('serves the listed installations, and only those', () =>
    Effect.promise(async () => {
      const threads = namespaceOf('threads')
      const env = { THREADS: threads, NOTRECODE_TOKEN: 'token', NOTRECODE_INSTALLATIONS: ' work, home ' }

      assert.strictEqual((await worker.fetch(named('home'), env)).status, 200)
      assert.strictEqual((await worker.fetch(named(undefined), env)).status, 200, 'an unlabelled request belongs to the first listed')
      assert.strictEqual((await worker.fetch(named('default'), env)).status, 404, 'the built-in default is not in the list')
      assert.deepStrictEqual(threads.asked, ['home', 'work'])
    }),
  )

  it.effect('serves the configured default when no list is set', () =>
    Effect.promise(async () => {
      const threads = namespaceOf('threads')
      const env = { THREADS: threads, NOTRECODE_TOKEN: 'token', NOTRECODE_INSTALLATION: 'mine' }

      assert.strictEqual((await worker.fetch(named(undefined), env)).status, 200)
      assert.strictEqual((await worker.fetch(named('mine'), env)).status, 200)
      assert.strictEqual((await worker.fetch(named('default'), env)).status, 404)
      assert.deepStrictEqual(threads.asked, ['mine', 'mine'])
    }),
  )
})
