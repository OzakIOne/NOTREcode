import * as Cloudflare from '@alchemy.run/cloudflare'
import { Effect, Redacted, Schema } from 'effect'
import { HttpClient, type HttpClientError, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { type Answer, domainCheck } from './domain-check.ts'

/**
 * The custom-domain guard every Cloudflare stack of NOTREcode runs before it attaches a host name (the task server's
 * `alchemy.run.ts`, the threads stack's `deploy/alchemy.cloudflare.ts`). It reads the zone, the name's records and the
 * Worker the name is attached to, and refuses before anything is written: a name outside the account's zones, a name
 * that holds a record of its own, or one attached to another Worker. Deploy time only: it signs in as the deployer.
 */

const Zones = Schema.Struct({ result: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })) })
const ApiProblem = Schema.Struct({ errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))) })
const Domains = Schema.Struct({ result: Schema.Array(Schema.Struct({ hostname: Schema.String, service: Schema.String })) })
const Records = Schema.Struct({ result: Schema.Array(Schema.Struct({ type: Schema.String, content: Schema.String })) })

/** Cloudflare answered a read with something other than 200; the message says what it said and the sign-in to use. */
class CloudflareRefused extends Schema.TaggedError<CloudflareRefused>()('CloudflareRefused', { message: Schema.String }) {}

/**
 * The deploy stops here, before anything is written, with this text. A defect, not a failure: a chosen name that is
 * already taken is not configuration read wrong, it is a refusal to touch what is there, and `Alchemy.Stack` takes a
 * failure channel of `ConfigError` only.
 */
const refuse = (said: string) => Effect.die(new Error(said))

type Credentials = Effect.Success<typeof Cloudflare.CloudflareEnvironment.current>

/** The deploying account's own headers, in the three shapes Alchemy's Cloudflare sign-in can resolve to. */
const headersOf = (credentials: Credentials) =>
  credentials.type === 'apiToken'
    ? { authorization: `Bearer ${Redacted.value(credentials.apiToken)}` }
    : credentials.type === 'oauth'
      ? { authorization: `Bearer ${Redacted.value(credentials.accessToken)}` }
      : { 'x-auth-email': Redacted.value(credentials.email), 'x-auth-key': Redacted.value(credentials.apiKey) }

/** The zones `hostname` could belong to, longest first: `a.b.example.com` → itself, `b.example.com`, `example.com`. */
const zonesOf = (hostname: string) => {
  const labels = hostname.split('.')

  return labels.slice(0, -1).map((_, index) => labels.slice(index).join('.'))
}

/**
 * Refuses a hostname that already holds a DNS record of its own. Cloudflare's own API refuses to attach a custom domain
 * over an existing record, and this says which one first, so a deploy neither replaces it nor half-fails on DNS. A
 * record matched only by the zone's wildcard does not count: a wildcard's own name is `*.example.com`, and the custom
 * domain adds `example.com` beside it without touching it.
 */
const guardDomain = Effect.fn('deploy domain guard')(function* (hostname: string, ours: (worker: string) => boolean) {
  const credentials = yield* Cloudflare.CloudflareEnvironment.current
  const client = yield* HttpClient.HttpClient
  const headers = headersOf(credentials)

  /** What Cloudflare said about a request it answered with something other than 200, when its body says anything. */
  const refusedAnswer = (response: HttpClientResponse.HttpClientResponse, path: string) =>
    HttpClientResponse.schemaBodyJson(ApiProblem)(response).pipe(
      Effect.match({
        onSuccess: (problem: Schema.Schema.Type<typeof ApiProblem>): Schema.Schema.Type<typeof ApiProblem> | undefined => problem,
        onFailure: (): Schema.Schema.Type<typeof ApiProblem> | undefined => undefined,
      }),
      Effect.map(
        problem =>
          `Cloudflare answered ${String(response.status)} to ${path}${problem?.errors?.[0] === undefined ? '' : `: ${problem.errors[0].message}`}. The DNS check needs a sign-in that may read this zone (Zone Read), then deploy again.`,
      ),
    )

  const get = <S extends Schema.Codec<unknown, unknown>>(schema: S, path: string) =>
    client
      .execute(HttpClientRequest.get(new URL(path, 'https://api.cloudflare.com/client/v4/')).pipe(HttpClientRequest.setHeaders(headers)))
      .pipe(
        Effect.flatMap((response): Effect.Effect<S['Type'], CloudflareRefused | HttpClientError.HttpClientError | Schema.SchemaError, S['DecodingServices']> =>
          response.status === 200
            ? HttpClientResponse.schemaBodyJson(schema)(response)
            : Effect.flatMap(refusedAnswer(response, path), said => Effect.fail(new CloudflareRefused({ message: said }))),
        ),
      )

  const zones = yield* Effect.forEach(zonesOf(hostname), zone => get(Zones, `zones?name=${encodeURIComponent(zone)}`).pipe(Effect.map(found => found.result)), {
    concurrency: 1,
  }).pipe(Effect.catch(error => refuse(`The zones under ${hostname} could not be read: ${error instanceof Error ? error.message : String(error)}`)))
  const zone = zones.flat()[0]
  if (zone === undefined) return yield* refuse(`${hostname} is not in a zone these credentials can see. Add the zone, or pick a name under one they hold.`)

  // Some sign-ins may read zones but not their records, or not the Workers. What could not be read is said, not guessed.
  const answered = <A, E, R>(ask: Effect.Effect<A, E, R>): Effect.Effect<Answer<A>, never, R> =>
    Effect.match(ask, { onSuccess: value => ({ read: true, value }), onFailure: () => ({ read: false }) })
  const [records, attachedTo] = yield* Effect.all(
    [
      answered(get(Records, `zones/${encodeURIComponent(zone.id)}/dns_records?name=${encodeURIComponent(hostname)}`).pipe(Effect.map(found => found.result))),
      answered(
        get(Domains, `accounts/${encodeURIComponent(credentials.accountId)}/workers/domains?hostname=${encodeURIComponent(hostname)}`).pipe(
          Effect.map(found => found.result.find(each => each.hostname === hostname)?.service),
        ),
      ),
    ],
    { concurrency: 2 },
  )
  const check = domainCheck({ hostname, ours, records, attachedTo })
  if (check._tag === 'Refuse') return yield* refuse(check.said)

  return { zone, recordCheck: check.said }
})

export const DomainGuard = { guard: guardDomain, refuse }
