import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { bodyText, withBodyLimit } from '@notrecode/transport/body-limit'
import type { HttpMount, MountedRoute } from '@notrecode/transport/http-mount'
import { ByteSize, Effect, Schema } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { TriggersConfig } from './settings.ts'

const WebhookResult = Schema.Struct({
  status: Schema.Int,
  message: Schema.String,
  fire: Schema.NullOr(Schema.Struct({ id: Schema.String, outcome: Schema.String })),
})
const decodeResult = Schema.decodeUnknownEffect(WebhookResult)

/** Deliveries are anonymous on the wire; the HMAC signature (checked by `triggers.webhook`) is what authenticates them. */
const webhookInvocation = { participant: { id: 'webhook', kind: 'webhook' as const }, scope: {}, correlationId: 'webhook' }

/**
 * `POST <prefix><trigger id>`: hands the raw body and headers to `triggers.webhook`, which verifies the trigger's HMAC
 * secret and fires. With the plugin's generation gone it answers 404 with a hint.
 */
const webhookRoute = (options: { readonly kernel: KernelShape; readonly prefix: string }): MountedRoute => ({
  prefix: options.prefix,
  app: Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'POST') return HttpServerResponse.jsonUnsafe({ error: 'POST only' }, { status: 405 })
    const id = decodeURIComponent((request.url.split('?')[0] ?? '').slice(options.prefix.length))
    if (id === '' || id.includes('/')) return HttpServerResponse.jsonUnsafe({ error: `POST ${options.prefix}<trigger id>` }, { status: 404 })
    // GitHub caps payloads at 25 MB; one delivery is read whole because the signature covers the exact bytes.
    const body = yield* bodyText(request).pipe(withBodyLimit(ByteSize.mebibytes(25)))
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(request.headers)) if (typeof value === 'string') headers[name] = value
    return yield* options.kernel.invokeEncoded('triggers.webhook', { id, headers, body }).pipe(
      Effect.flatMap(decodeResult),
      Effect.map(result => HttpServerResponse.jsonUnsafe({ message: result.message, fire: result.fire }, { status: result.status })),
      Effect.catch(error =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            {
              error: error._tag === 'ResolutionError' ? 'the triggers plugin is not loaded; enable plugins.builtin.triggers' : `delivery failed: ${error._tag}`,
            },
            { status: error._tag === 'ResolutionError' ? 404 : 500 },
          ),
        ),
      ),
      Effect.provideService(CurrentInvocation, webhookInvocation),
      Effect.withSpan('webhook deliver', { attributes: { trigger: id } }),
    )
  }),
})

/** No route when the entry or its `webhooks` are off; `webhooks.path` moves it off the manifest's `/hooks/`. */
export const httpMount: HttpMount = context => {
  if (context.entry?.enabled === false) return Effect.succeed(undefined)
  const decoded = Schema.decodeUnknownOption(TriggersConfig)(context.entry?.config ?? {})
  if (decoded._tag === 'None' || decoded.value.webhooks?.enabled === false) return Effect.succeed(undefined)
  return Effect.succeed(webhookRoute({ kernel: context.kernel, prefix: decoded.value.webhooks?.path ?? context.prefix }))
}
