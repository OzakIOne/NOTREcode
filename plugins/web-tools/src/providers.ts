import { contribute } from '@maocode/kernel'
import { Duration, Effect, Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import type { ProviderConfig, ProviderId } from './config.ts'
import { defineSearchProvider, type ProviderSearchInput, registerSearchProvider, type SearchHit, WebSearchFailed } from './contracts.ts'

/**
 * The built-in search providers. Each is its own operation (`web.provider.<id>`) and registers itself in
 * `web.providers`, exactly as a third-party provider plugin would; `web.search` knows none of them by name.
 *
 * Request and response shapes: Brave Web Search API v1, Tavily `/search`, Exa `/search`, SearXNG `format=json`, and the
 * DuckDuckGo HTML endpoint (no key; its markup is scraped, so it is the least stable and only used when configured).
 * Brave's snippet clean-up follows `@dshfiles/web-search-brave` (MIT).
 */

export type ResolveSecret = (ref: string) => Effect.Effect<Redacted.Redacted<string>, { readonly message: string }>

interface Builtin {
  readonly id: ProviderId
  readonly name: string
  readonly setup: string
}

export const builtinProviders: ReadonlyArray<Builtin> = [
  { id: 'brave', name: 'Brave Search', setup: 'apiKey secret:BRAVE, with NOTRECODE_SECRET_BRAVE exported' },
  { id: 'tavily', name: 'Tavily', setup: 'apiKey secret:TAVILY, with NOTRECODE_SECRET_TAVILY exported' },
  { id: 'exa', name: 'Exa', setup: 'apiKey secret:EXA, with NOTRECODE_SECRET_EXA exported' },
  { id: 'searxng', name: 'SearXNG', setup: 'url of your instance, with its JSON format enabled' },
  { id: 'duckduckgo', name: 'DuckDuckGo (HTML)', setup: 'no key; it scrapes the HTML page' },
]

const timeout = Duration.seconds(20)
const maxSnippet = 600

const namedEntities = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
])

const entity = (match: string, code: string) => {
  if (code.startsWith('#x')) return String.fromCodePoint(Number.parseInt(code.slice(2), 16))
  if (code.startsWith('#')) return String.fromCodePoint(Number.parseInt(code.slice(1), 10))
  return namedEntities.get(code) ?? match
}

/** Providers return highlighter markup (`<strong>`) and entities in snippets; hits carry plain text. */
const plain = (text: string) =>
  text
    .replace(/<[^>]*>/gu, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, entity)
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxSnippet)

const hit = (fields: {
  readonly title?: string | null | undefined
  readonly url: string
  readonly snippet?: string | null | undefined
  readonly publishedAt?: string | null | undefined
}): SearchHit => ({
  title: plain(fields.title ?? '') || fields.url,
  url: fields.url,
  snippet: plain(fields.snippet ?? ''),
  publishedAt: fields.publishedAt ?? null,
})

const dedupe = (hits: ReadonlyArray<SearchHit>, limit: number) => {
  const seen = new Set<string>()
  return hits
    .filter(each => {
      if (seen.has(each.url)) return false
      seen.add(each.url)
      return true
    })
    .slice(0, limit)
}

const failed = (provider: string, message: string, hint: string) => new WebSearchFailed({ provider, message, hint })

const statusHint = (provider: string, status: number) =>
  status === 401 || status === 403
    ? `${provider} rejected the credentials: check the secret the apiKey reference names.`
    : status === 429
      ? `${provider} rate limit reached: retry later, or list another provider first.`
      : `${provider} answered HTTP ${status}: retry, or list another provider first.`

/** Sends one request and decodes the JSON body with `schema`; transport, status, timeout and shape errors are `WebSearchFailed`. */
const call = <A>(options: { readonly provider: string; readonly request: HttpClientRequest.HttpClientRequest; readonly schema: Schema.Codec<A, unknown> }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(options.request).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(failed(options.provider, `${options.provider} did not answer in time`, 'Retry later.')),
      }),
      Effect.mapError(error =>
        error instanceof WebSearchFailed
          ? error
          : failed(options.provider, `${options.provider} request failed: ${error.message}`, 'Check the network, then retry.'),
      ),
    )
    if (response.status >= 400)
      return yield* failed(options.provider, `${options.provider} answered HTTP ${response.status}`, statusHint(options.provider, response.status))
    return yield* HttpClientResponse.schemaBodyJson(options.schema)(response).pipe(
      Effect.mapError(() =>
        failed(
          options.provider,
          `${options.provider} returned an unexpected response`,
          'The provider changed its API; report it, and list another provider first meanwhile.',
        ),
      ),
    )
  })

const BraveResponse = Schema.Struct({
  web: Schema.optionalKey(
    Schema.Struct({
      results: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            title: Schema.optionalKey(Schema.String),
            url: Schema.String,
            description: Schema.optionalKey(Schema.String),
            page_age: Schema.optionalKey(Schema.String),
            age: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
})

const TavilyResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      url: Schema.String,
      content: Schema.optionalKey(Schema.NullOr(Schema.String)),
      published_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const ExaResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      url: Schema.String,
      text: Schema.optionalKey(Schema.NullOr(Schema.String)),
      summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
      highlights: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      publishedDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const SearxngResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      url: Schema.String,
      content: Schema.optionalKey(Schema.String),
      publishedDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const keyOf = (provider: string, ref: string, resolveSecret: ResolveSecret | undefined) =>
  resolveSecret === undefined
    ? Effect.fail(
        failed(
          provider,
          `${provider} needs ${ref}, but this runtime resolves no secrets`,
          'Run web.search inside the maocode runtime, which resolves secret: references.',
        ),
      )
    : resolveSecret(ref).pipe(
        Effect.mapError(error =>
          failed(provider, error.message, `Export the variable for ${ref} in the server's environment, or map it with \`mao config edit\` under secrets.`),
        ),
      )

const searchWith = (config: ProviderConfig, input: ProviderSearchInput, resolveSecret: ResolveSecret | undefined) =>
  Effect.gen(function* () {
    const limit = input.limit
    switch (config.id) {
      case 'brave': {
        const key = yield* keyOf('brave', config.apiKey, resolveSecret)
        const request = HttpClientRequest.get(config.endpoint ?? 'https://api.search.brave.com/res/v1/web/search').pipe(
          HttpClientRequest.setUrlParams({ q: input.query, count: String(limit), safesearch: config.safesearch ?? 'moderate' }),
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader('x-subscription-token', Redacted.value(key)),
        )
        const body = yield* call({ provider: 'brave', request, schema: BraveResponse })
        return (body.web?.results ?? []).map(each =>
          hit({ title: each.title, url: each.url, snippet: each.description, publishedAt: each.page_age ?? each.age }),
        )
      }
      case 'tavily': {
        const key = yield* keyOf('tavily', config.apiKey, resolveSecret)
        const request = yield* HttpClientRequest.post(config.endpoint ?? 'https://api.tavily.com/search').pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bearerToken(Redacted.value(key)),
          HttpClientRequest.bodyJson({ query: input.query, max_results: limit, search_depth: 'basic' }),
          Effect.mapError(() => failed('tavily', 'the Tavily request could not be encoded', 'Shorten the query and retry.')),
        )
        const body = yield* call({ provider: 'tavily', request, schema: TavilyResponse })
        return body.results.map(each => hit({ title: each.title, url: each.url, snippet: each.content, publishedAt: each.published_date }))
      }
      case 'exa': {
        const key = yield* keyOf('exa', config.apiKey, resolveSecret)
        const request = yield* HttpClientRequest.post(config.endpoint ?? 'https://api.exa.ai/search').pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader('x-api-key', Redacted.value(key)),
          HttpClientRequest.bodyJson({ query: input.query, numResults: limit, contents: { highlights: true } }),
          Effect.mapError(() => failed('exa', 'the Exa request could not be encoded', 'Shorten the query and retry.')),
        )
        const body = yield* call({ provider: 'exa', request, schema: ExaResponse })
        return body.results.map(each =>
          hit({ title: each.title, url: each.url, snippet: each.highlights?.join(' … ') ?? each.summary ?? each.text, publishedAt: each.publishedDate }),
        )
      }
      case 'searxng': {
        const request = HttpClientRequest.get(new URL('search', config.url.endsWith('/') ? config.url : `${config.url}/`)).pipe(
          HttpClientRequest.setUrlParams({ q: input.query, format: 'json' }),
          HttpClientRequest.acceptJson,
        )
        const body = yield* call({ provider: 'searxng', request, schema: SearxngResponse }).pipe(
          Effect.mapError(error =>
            error.message.includes('HTTP 403')
              ? failed('searxng', error.message, 'Enable the JSON format on the instance: add json to search.formats in its settings.yml.')
              : error,
          ),
        )
        return body.results.map(each => hit({ title: each.title, url: each.url, snippet: each.content, publishedAt: each.publishedDate }))
      }
      case 'duckduckgo': {
        const client = yield* HttpClient.HttpClient
        const request = HttpClientRequest.get(config.endpoint ?? 'https://html.duckduckgo.com/html/').pipe(
          HttpClientRequest.setUrlParams({ q: input.query }),
          HttpClientRequest.setHeaders({ accept: 'text/html', 'user-agent': 'Mozilla/5.0 (compatible; maocode web.search)' }),
        )
        const response = yield* client.execute(request).pipe(
          Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.fail(failed('duckduckgo', 'duckduckgo did not answer in time', 'Retry later.')) }),
          Effect.mapError(error =>
            error instanceof WebSearchFailed ? error : failed('duckduckgo', `duckduckgo request failed: ${error.message}`, 'Check the network, then retry.'),
          ),
        )
        if (response.status >= 400) return yield* failed('duckduckgo', `duckduckgo answered HTTP ${response.status}`, statusHint('duckduckgo', response.status))
        const html = yield* response.text.pipe(Effect.mapError(error => failed('duckduckgo', `reading duckduckgo failed: ${error.message}`, 'Retry.')))
        // The HTML parser loads with the scraper on the first DuckDuckGo result, not at boot.
        return (yield* Effect.promise(() => import('./duckduckgo.ts'))).parseDuckDuckGo(html).map(each => hit(each))
      }
    }
  }).pipe(
    Effect.map(hits => ({ results: dedupe(hits, input.limit) })),
    Effect.tap(output => Effect.annotateCurrentSpan({ results: output.results.length })),
    Effect.withSpan('web search provider', { attributes: { provider: config.id, limit: input.limit } }),
  )

/**
 * The built-ins as providers: each configured one gets its operation and implementation; every built-in is registered,
 * so `web.providers` also lists the unconfigured ones with how to set them up.
 */
export const builtinProviderPlan = (configured: ReadonlyArray<ProviderConfig>) => {
  const active = configured.flatMap(config => {
    const builtin = builtinProviders.find(each => each.id === config.id)
    return builtin === undefined ? [] : [{ builtin, config, operation: defineSearchProvider(config.id) }]
  })
  const idle = builtinProviders.filter(each => !configured.some(config => config.id === each.id))
  return {
    operations: active.map(each => each.operation),
    contributions: (options: { readonly resolveSecret: ResolveSecret | undefined; readonly http: HttpClient.HttpClient }) => [
      ...active.flatMap(each => [
        contribute(each.operation).impl({
          name: each.builtin.id,
          run: input => searchWith(each.config, input, options.resolveSecret).pipe(Effect.provideService(HttpClient.HttpClient, options.http)),
        }),
        registerSearchProvider({ id: each.builtin.id, name: each.builtin.name, operation: each.operation.id, configured: true, setup: each.builtin.setup }),
      ]),
      ...idle.map(each => registerSearchProvider({ id: each.id, name: each.name, operation: `web.provider.${each.id}`, configured: false, setup: each.setup })),
    ],
  }
}
