import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Stream } from 'effect'
import { connect, connectLocal, errorHint, type MaocodeClient } from '../src/index.ts'
import { attempt, greeting, scratch } from './harness.ts'

/**
 * `plugins/agent-loop/README.md` Open 1: "`agent.events` is per process and per plugin generation: a hot reload of this
 * plugin starts a new feed, and turns resumed in another process publish there. Cross-process delivery needs the
 * transport." The transport does carry the feed to a remote caller. This is `verification/src/checks/agent-events.ts`
 * (plan 17's R1) as a test, so the claim is gated by the suite instead of a periodic run.
 *
 * The feed is live, not replayed, so the first turn can race the subscription: a second turn follows it, by which time
 * the server's subscriber exists. The models are scripted, so this spends no tokens.
 */

const token = 'sdk-remote-events-9c31'

const serverConfig = {
  server: {
    port: 0,
    tokens: [{ token: 'secret:VERIFY', participant: { id: 'verify', kind: 'human' } }],
    expose: ['@default', 'agent.run', 'agent.events', 'tools.list'],
  },
}

/** The `agent.events` deliveries of one thread, from an optional cursor, as the remote client sees them. */
const events = (client: MaocodeClient, threadId: string, after?: number) =>
  Stream.fromAsyncIterable(
    client.agent.events(after === undefined ? { threadId } : { threadId, after }),
    error => new Error(`the agent.events stream over the socket failed: ${String(error)} — ${errorHint({ error, channel: 'sdk' })}`),
  )

/** A watcher that never receives names the wait instead of hanging the test. */
const withinBudget = <A, E, R>(effect: Effect.Effect<A, E, R>, what: string) =>
  effect.pipe(
    Effect.timeout('20 seconds'),
    Effect.catchTag('TimeoutError', () => Effect.fail(new Error(`no agent event ${what} reached the remote client within 20 s`))),
  )

const head = (client: MaocodeClient, threadId: string, after?: number, what = 'live') =>
  withinBudget(events(client, threadId, after).pipe(Stream.take(1), Stream.runHead), what).pipe(
    Effect.map(Option.getOrThrowWith(() => new Error(`the ${what} agent.events stream ended without a delivery`))),
  )

describe('agent events over the transport', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'a remote client receives a live event for its thread over the WebSocket, and a resume after that cursor carries what follows',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeInstallation(serverConfig)
          const host = yield* Effect.acquireRelease(
            Effect.sync(() =>
              connectLocal({
                home: dirs.home,
                project: null,
                profile: 'server',
                env: { NOTRECODE_SECRET_VERIFY: token },
                capabilities: ['models', 'agent-loop'],
                scripted: greeting,
              }),
            ),
            client => Effect.promise(() => client.close()),
          )
          const info = yield* attempt(() => host.call('runtime.info', {}))
          const address = info.server
          assert.isNotNull(address, 'the server profile binds the transport')
          if (address === null) return

          const client = yield* Effect.acquireRelease(
            attempt(() => connect(address.url, { token })),
            opened => Effect.promise(() => opened.close()),
          )
          const thread = yield* attempt(() => client.threads.create({ title: 'Remote events' }))

          // The namespace call keeps the event a decoded `AgentEvent`: `stream('<id>')` would be plain JSON.
          const [delivery] = yield* Effect.all(
            [
              head(client, thread.id),
              Effect.gen(function* () {
                yield* attempt(() => client.chat(thread.id, 'Say hello'))
                yield* attempt(() => client.chat(thread.id, 'Say hello again'))
              }),
            ],
            { concurrency: 'unbounded' },
          )
          assert.notStrictEqual(delivery._tag, 'Lagged', 'the first delivery is an event, not a lag')
          if (delivery._tag === 'Lagged') return
          assert.strictEqual(delivery.event.threadId, thread.id, 'the live event belongs to the thread that was watched')
          assert.isAtLeast(delivery.event.step, 0)

          // Another turn races the resumed subscription, as above, so an empty resume cannot pass.
          const [resumed] = yield* Effect.all(
            [head(client, thread.id, delivery.cursor, 'resumed'), attempt(() => client.chat(thread.id, 'Say hello a third time'))],
            { concurrency: 'unbounded' },
          )
          assert.notStrictEqual(resumed._tag, 'Lagged', 'the resumed delivery is an event, not a lag')
          if (resumed._tag === 'Lagged') return
          assert.isAbove(resumed.cursor, delivery.cursor, `the resume after cursor ${delivery.cursor} starts after it only`)
        }).pipe(Effect.scoped),
      // Boots a server runtime with the agent loop, dials it and runs three scripted turns over a WebSocket.
      30_000,
    )
  })
})
