import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { hmacHex, macLayer, triggersCreate, triggersHistory } from '@maocode/triggers'
import { Clock, Effect, Layer, Option } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const hookSecret = 'whsec-loopback'

const deliver = (url: string, body: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(body, 'application/json'), HttpClientRequest.setHeaders(headers)),
    )
    return { status: response.status, body: yield* response.json }
  }).pipe(Effect.orDie)

describe('webhooks on the server profile', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, platform), { excludeTestServices: true })(it => {
    it.effect('POST /hooks/<id> verifies the HMAC with the secret reference and fires; a bad signature is 401', () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] } })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const running = Option.getOrThrow((yield* Runtime).server)
          const trigger = yield* kernel.invoke(triggersCreate, {
            name: 'ci finished',
            source: { type: 'webhook', config: { preset: 'generic', secret: 'secret:HOOK' } },
            action: { _tag: 'Invoke', operation: 'events.publish', input: { source: 'ci', type: '{{event.data.payload.status}}' } },
          })
          const body = JSON.stringify({ status: 'green', summary: 'CI green on main' })
          const now = yield* Clock.currentTimeMillis
          const signature = yield* Effect.provide(hmacHex(hookSecret, `${now}.${body}`), macLayer)
          const headers = { 'x-maocode-timestamp': String(now), 'x-maocode-delivery': 'ci-1' }
          const url = `${running.url}/hooks/${trigger.id}`

          const accepted = yield* deliver(url, body, { ...headers, 'x-maocode-signature': `sha256=${signature}` })
          assert.strictEqual(accepted.status, 202)
          const forged = yield* deliver(url, body, { ...headers, 'x-maocode-signature': `sha256=${'0'.repeat(64)}` })
          assert.strictEqual(forged.status, 401)
          const unknown = yield* deliver(`${running.url}/hooks/trg_missing`, body, headers)
          assert.strictEqual(unknown.status, 404)

          const history = yield* kernel.invoke(triggersHistory, { id: trigger.id })
          assert.deepStrictEqual(history.map(fire => fire.outcome).toSorted(), ['fired', 'rejected'])
          assert.deepInclude(history.find(fire => fire.outcome === 'fired')?.result ?? {}, { source: 'ci', type: 'green' })
        }).pipe(
          Effect.provide(
            server({ project: null, pluginLoad: 'off' }).pipe(
              Layer.provide(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_SECRET_ALICE: 'alice-token', NOTRECODE_SECRET_HOOK: hookSecret })),
            ),
          ),
        )
      }).pipe(Effect.scoped),
    )
  })
})
