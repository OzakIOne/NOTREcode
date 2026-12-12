import * as NodeDns from '@effect/platform-node/NodeDns'
import { makeKernel } from '@maocode/kernel'
import { webFetch, webSearch, webToolsPlugin } from '@maocode/web-tools'
import { Context, Effect, FileSystem, Layer, Path, Redacted } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { type Check, CheckFailure, Checks } from '../check.ts'

const failure = (what: string) => (error: { readonly message: string; readonly _tag?: string }) =>
  new CheckFailure({
    message: `${what}: ${error.message}`,
    hint: 'hint' in error && typeof error.hint === 'string' ? error.hint : 'Rerun with --only and read the error.',
  })

/** The query and endpoint the Brave provider itself uses, so the recorded answer is that provider's answer. */
const braveQuery = 'effect typescript library'
const braveEndpoint = 'https://api.search.brave.com/res/v1/web/search'

/**
 * The raw answer, kept next to the feature (`verification/artifacts/web-tools/brave-<date>.json`) so a later reader can
 * see what the API really sent on the day the check passed, without spending another query on it.
 */
const recordBraveAnswer = (input: { readonly repoRoot: string; readonly raw: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(input.repoRoot, 'verification', 'artifacts', 'web-tools')
    const file = path.join(directory, `brave-${new Date().toISOString().slice(0, 10)}.json`)
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(file, `${input.raw}\n`)
    return path.relative(input.repoRoot, file)
  }).pipe(
    Effect.mapError(
      error =>
        new CheckFailure({
          message: `the Brave answer could not be recorded: ${error.message}`,
          hint: 'Check that the checkout is writable: the record is the evidence plans/17 WT1 asks for.',
        }),
    ),
  )

/**
 * `plugins/web-tools/README.md` Open 1: the providers are tested against a local server speaking each provider's shape,
 * not against the real API. With `NOTRECODE_SECRET_BRAVE` set (what `secret:BRAVE` resolves to), this sends one real
 * Brave query, records the raw answer as evidence (WT1), and asserts that answer normalizes into hits through
 * `web.search` (WT1). The recorded file is replayed to `web.search`, so one query pays for both halves.
 */
export const braveSearch: Check = {
  id: 'web-tools/brave-search',
  title: 'A real Brave query through web.search returns normalized hits',
  cost: 'tokens',
  ledger: 'WT1',
  requires: { env: ['NOTRECODE_SECRET_BRAVE'], note: 'one Brave Search API query (free tier: 2000 a month)' },
  run: context =>
    Effect.gen(function* () {
      const key = context.env['NOTRECODE_SECRET_BRAVE'] ?? ''
      // One real query, sent the way the provider sends it, so the bytes saved below are the bytes it reads.
      const http = Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient)
      const response = yield* http
        .execute(
          HttpClientRequest.get(braveEndpoint).pipe(
            HttpClientRequest.setUrlParams({ q: braveQuery, count: '5', safesearch: 'moderate' }),
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeader('x-subscription-token', key),
          ),
        )
        .pipe(Effect.mapError(failure('the Brave API request failed')))
      const raw = yield* response.text.pipe(Effect.mapError(failure('reading the Brave answer failed')))
      yield* Checks.requireThat(response.status < 400, `Brave answered HTTP ${response.status}`, Checks.quote(raw))
      const recorded = yield* recordBraveAnswer({ repoRoot: context.repoRoot, raw })
      // The saved answer is what `web.search` normalizes: the replay client answers the provider's own request with it.
      const replay = HttpClient.make(request =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } }))),
      )
      const kernel = yield* makeKernel([
        webToolsPlugin({
          expose: false,
          http: Layer.succeed(HttpClient.HttpClient, replay),
          config: { search: { providers: [{ id: 'brave', apiKey: 'secret:BRAVE' }] } },
          resolveSecret: () => Effect.succeed(Redacted.make(key)),
        }),
      ]).pipe(Effect.mapError(failure('the web-tools plugin did not load')))
      const found = yield* kernel.invoke(webSearch, { query: braveQuery, limit: 5 }).pipe(Effect.mapError(failure('web.search failed')))
      yield* Checks.requireThat(found.provider === 'brave', `answered by ${found.provider}, not brave`)
      yield* Checks.requireThat(found.results.length > 0, 'Brave returned no hits for a common query', Checks.quote(raw, 4))
      yield* Checks.requireThat(
        found.results.every(hit => hit.url.startsWith('http') && hit.title !== '' && !hit.snippet.includes('<')),
        'a hit is not normalized (missing url or title, or markup left in the snippet)',
        JSON.stringify(found.results[0]),
      )
      return Checks.passed(
        `brave answered ${found.results.length} normalized hits, recorded in ${recorded}`,
        found.results.map(hit => `${hit.title} — ${hit.url}`).join('\n'),
      )
    }),
}

/**
 * The address guard resolves host names with the platform resolver before fetching (`fetcher.ts`); tests use a static
 * resolver. This fetches a public page over the real network and DNS, and asserts the guard let it through and the
 * extraction produced markdown.
 */
export const fetchPublic: Check = {
  id: 'web-tools/fetch-public',
  title: 'web.fetch reads a public page through real DNS and the address guard',
  cost: 'none',
  ledger: 'WT2',
  requires: { note: 'network access to example.com' },
  run: () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([webToolsPlugin({ expose: false, dns: NodeDns.layer })]).pipe(
        Effect.mapError(failure('the web-tools plugin did not load')),
      )
      const page = yield* kernel.invoke(webFetch, { url: 'https://example.com/' }).pipe(Effect.mapError(failure('web.fetch failed')))
      yield* Checks.requireThat(page.status === 200, `example.com answered ${page.status}`)
      yield* Checks.requireThat(page.title === 'Example Domain', `the title is ${page.title ?? 'missing'}, not Example Domain`)
      yield* Checks.requireThat(page.content.includes('documentation examples'), 'the extracted markdown lacks the page text', Checks.quote(page.content, 6))
      const local = yield* Effect.exit(kernel.invoke(webFetch, { url: 'http://localhost/' }))
      yield* Checks.requireThat(local._tag === 'Failure', 'localhost was fetched: the guard did not refuse it')
      return Checks.passed('example.com fetched and extracted; localhost refused', Checks.quote(page.content, 4))
    }),
}
