import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { definePlugin, Kernel } from '@maocode/kernel'
import { runKind, runsStart } from '@maocode/runs'
import { connect } from '@maocode/transport/client'
import { Effect, Layer, Option, Schema } from 'effect'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * `runs.start` is in the `@default` exposure group, so a token configured for the plain client set holds it. Starting a
 * kind that spends the owner's model accounts must still need that kind's start operation: the exposure grants
 * `runs.start`, not what it starts. The server hands each caller its grant (`server.expose` expanded, `@tools` included);
 * `runs.start` refuses a kind whose start operation is missing from it, and the owner at the keyboard (no grant) keeps
 * every kind.
 */

const gatedKind = 'fixture.gated'

const GatedOutput = Schema.Struct({ ok: Schema.Boolean })

/** The fixture the tests start: a kind that declares the operation a caller must be granted, like `agent.turn` does. */
const gatedPlugin = definePlugin({
  id: 'fixture-gated',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: gatedKind,
      description: 'Spends the owner’s accounts: only a caller granted agent.run may start it.',
      input: Schema.Struct({}),
      output: GatedOutput,
      startOperation: 'agent.run',
      run: () => Effect.succeed({ ok: true }),
    }),
  ]),
})

const token = 'alice-token-7c1e'
const owner = { id: 'alice', kind: 'human' as const }

describe('a token granted runs.start but not a kind’s start operation', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor, platform), { excludeTestServices: true })(it => {
    it.effect(
      'is refused with an OperationDenied naming the operation to grant, while the owner at the keyboard starts it',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, {
            server: { host: '127.0.0.1', port: 0, tokens: [{ token: 'secret:ALICE', participant: owner }], expose: ['@default'] },
          })
          yield* Effect.gen(function* () {
            const runtime = yield* Runtime
            const running = Option.getOrThrow(runtime.server)
            const client = yield* connect(running.wsUrl, { token })

            // `@default` serves runs.start: the call reaches the kernel, and the kind check is what refuses it.
            const refused = yield* Effect.flip(client.invokeById(runsStart.id, { kind: gatedKind, input: {}, runId: 'token-restricted' }))
            assert.strictEqual(refused._tag, 'OperationDenied')
            if (refused._tag !== 'OperationDenied') return
            assert.include(refused.reason, gatedKind)
            assert.include(refused.reason, 'agent.run', 'names the operation the kind needs')
            assert.include(refused.reason, 'server.expose', 'names how to grant it to a token')
            assert.include(refused.reason, 'mao pair --expose agent.run', 'names how to grant it to a paired device')
            // Refused at admit: no run row was written.
            assert.deepStrictEqual(yield* client.invokeById('runs.list', {}), [])
          }).pipe(
            Effect.provide(
              server({ project: null, pluginLoad: 'off', plugins: [gatedPlugin] }).pipe(
                Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_ALICE: token })),
              ),
            ),
          )
        }).pipe(Effect.scoped),
      // A fresh home, a real server bind and a WebSocket handshake, on a machine running several agents at once.
      30_000,
    )
  })

  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor, platform), { excludeTestServices: true })(it => {
    it.effect(
      'starts it once the token is granted @ui, and the owner at the keyboard always could',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, {
            server: { host: '127.0.0.1', port: 0, tokens: [{ token: 'secret:ALICE', participant: owner }], expose: ['@default', '@ui'] },
          })
          yield* Effect.gen(function* () {
            const runtime = yield* Runtime
            const running = Option.getOrThrow(runtime.server)
            const client = yield* connect(running.wsUrl, { token })
            const started = Schema.decodeUnknownSync(Schema.Struct({ state: Schema.String, kind: Schema.String }))(
              yield* client.invokeById(runsStart.id, { kind: gatedKind, input: {}, runId: 'ui-granted' }),
            )
            assert.deepInclude(started, { state: 'completed', kind: gatedKind })
            // The owner at the keyboard carries no grant, so every kind stays theirs.
            const owner = yield* Kernel
            const local = yield* owner.invoke(runsStart, { kind: gatedKind, input: {}, runId: 'owner-gated' })
            assert.deepInclude(local, { state: 'completed', kind: gatedKind })
          }).pipe(
            Effect.provide(
              server({ project: null, pluginLoad: 'off', plugins: [gatedPlugin] }).pipe(
                Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_ALICE: token })),
              ),
            ),
          )
        }).pipe(Effect.scoped),
      // A fresh home, a real server bind and a WebSocket handshake, on a machine running several agents at once.
      30_000,
    )
  })
})
