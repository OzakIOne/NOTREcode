import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { threadsGet, ThreadNotFound } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { type ChatEvent, connect, connectLocal, errorHint, OperationDenied, Unauthenticated } from '../src/index.ts'
import { attempt, greeting, scratch } from './harness.ts'

const token = 'sdk-alice-token-51f0'

/** The default client allowlist plus the agent loop and tool discovery, for a token-holding script. */
const serverConfig = {
  server: {
    port: 0,
    tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }],
    expose: ['@default', 'agent.run', 'agent.events', 'tools.list'],
  },
}

describe('connect over loopback', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the same client surface reaches a server with a token: provenance, chat, typed errors and hints',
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
                env: { NOTRECODE_SECRET_ALICE: token },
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

          const refused = yield* Effect.flip(attempt(() => connect(address.wsUrl, { token: 'guess' })))
          assert.instanceOf(refused, Unauthenticated)
          assert.include(errorHint({ error: refused, channel: 'sdk' }), 'server.tokens')

          const client = yield* Effect.acquireRelease(
            attempt(() => connect(address.url, { token })),
            opened => Effect.promise(() => opened.close()),
          )
          assert.strictEqual(client.channel, 'remote')
          assert.deepStrictEqual(yield* attempt(() => client.participant()), { id: 'alice', kind: 'human' })

          const thread = yield* attempt(() => client.threads.create({ title: 'Remote script' }))
          assert.deepInclude(thread.createdBy, { id: 'alice', kind: 'human' }, 'provenance comes from the token')

          const events: Array<ChatEvent> = []
          const result = yield* attempt(() => client.chat(thread.id, 'Say hello', { onEvent: event => events.push(event) }))
          assert.deepInclude(result, { threadId: thread.id, state: 'completed', text: 'Hello from the agent.' })
          assert.deepStrictEqual(
            events.flatMap(event => (event._tag === 'Message' ? [event.message.seq] : [])),
            result.messages.map(message => message.seq),
            'stored replies reach onEvent through the resumable messages.watch',
          )

          const first = yield* attempt(async () => {
            // Breaking out of the loop cancels the subscription on the server.
            for await (const event of client.messages.watch({ thread: thread.id })) return event
            return undefined
          })
          assert.deepInclude(first, { _tag: 'Snapshot', thread: thread.id })
          assert.lengthOf(first?._tag === 'Snapshot' ? first.messages : [], 1 + result.messages.length, 'the prompt plus every reply')

          const missing = yield* Effect.flip(attempt(() => client.call(threadsGet, { thread: 'nope' })))
          assert.instanceOf(missing, ThreadNotFound, 'the remote error decodes to the same class as a local call')
          assert.strictEqual(errorHint({ error: missing, channel: 'sdk' }), missing.hint)

          const hidden = yield* Effect.flip(attempt(() => client.call('runs.recover', {})))
          assert.instanceOf(hidden, OperationDenied)
          assert.include(errorHint({ error: hidden, channel: 'sdk' }), 'server.expose')
        }).pipe(Effect.scoped),
      // Boots a server runtime with the agent loop, dials it twice and runs one scripted turn over WebSockets.
      15_000,
    )
  })
})
