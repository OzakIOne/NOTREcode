import * as NodeDns from '@effect/platform-node/NodeDns'
import { makeKernel } from '@maocode/kernel'
import { type ProviderConfig, type SearchHit, WebSearchFailed, webSearch, webToolsPlugin } from '@maocode/web-tools'
import { Effect, Redacted, Result } from 'effect'
import { type Check, CheckFailure, type CheckContext, Checks, type Cost, type Requirement } from '../check.ts'

/**
 * `plugins/web-tools/README.md` Open 1 and plans/17 WT3: the search providers are tested against a local server speaking
 * each provider's shape, never against the real service. These checks send one real query per provider through
 * `web.search` and assert normalized hits: DuckDuckGo needs no key, SearXNG needs an instance, Tavily and Exa a secret.
 * A provider that answers a captcha or a rate limit instead of results is a *skip with the reason*: the plugin is not
 * proven there, and the ledger keeps the row open rather than going red for a page a scraper cannot read.
 */

/** What one provider answer proves: normalized hits, a refusal to skip on, or a real regression to fail. */
export interface ProviderSearchVerdict {
  readonly status: 'passed' | 'skipped' | 'failed'
  readonly detail: string
}

/**
 * The verdict for one provider answer, apart from the run so it is unit-tested on fixtures
 * (`verification/test/web-search-providers-check.test.ts`) instead of on the live network.
 */
export class WebSearchProviderVerdicts {
  /** The phrases a provider, or a scraped page standing in for results, writes when it will not answer. */
  static readonly refusal = /captcha|rate limit|too many requests|HTTP 429|anomal|access denied|unusual traffic/i

  /** Whether a failed call reads as "not now" (a captcha, a rate limit) rather than "the plugin is wrong". */
  static refused(message: string): boolean {
    return WebSearchProviderVerdicts.refusal.test(message)
  }

  /**
   * `passed` needs at least one hit whose URL is absolute and whose title is not empty, and no hit that is neither.
   * Hits with no title or a relative URL mean the normalization broke, which is a failure for every provider. No hits at
   * all is a failure for a JSON API answering normally, and a skip for a provider that scrapes an HTML page: it gets an
   * interstitial instead of results and that proves nothing about the plugin.
   */
  static judge(input: {
    readonly provider: string
    readonly query: string
    readonly hits: ReadonlyArray<Pick<SearchHit, 'title' | 'url'>>
    readonly scrapes: boolean
  }): ProviderSearchVerdict {
    const untitled = input.hits.find(hit => hit.title.trim() === '')
    if (untitled !== undefined) return { status: 'failed', detail: `${input.provider} returned a hit with an empty title: ${untitled.url}` }
    const relative = input.hits.find(hit => !/^https?:\/\//u.test(hit.url))
    if (relative !== undefined) return { status: 'failed', detail: `${input.provider} returned a hit whose URL is not absolute: ${relative.url}` }
    if (input.hits.length === 0)
      return input.scrapes
        ? { status: 'skipped', detail: `${input.provider} returned no hits for "${input.query}": it may be serving a captcha or rate-limiting this host` }
        : { status: 'failed', detail: `${input.provider} returned no hits for "${input.query}"` }
    return { status: 'passed', detail: `${input.provider} answered ${input.hits.length} normalized hits for "${input.query}"` }
  }
}

const failure = (what: string) => (error: { readonly message: string; readonly _tag?: string }) =>
  new CheckFailure({
    message: `${what}: ${error.message}`,
    hint: 'hint' in error && typeof error.hint === 'string' ? error.hint : 'Rerun with --only and read the error.',
  })

const defaultQuery = 'effect typescript library'

interface ProviderCheckOptions {
  readonly id: string
  readonly title: string
  readonly ledger: string
  readonly cost: Cost
  /** The provider id `web.search` reports back, and the `secret:` name for a keyed provider. */
  readonly provider: 'duckduckgo' | 'searxng' | 'tavily' | 'exa'
  /** Whether the provider answers by scraping HTML, so no hits may mean an interstitial rather than a bug. */
  readonly scrapes: boolean
  readonly requires: Requirement
  /** The provider's config, read from the check's environment: a key or an instance URL, never checked in. */
  readonly config: (context: CheckContext) => ProviderConfig | undefined
  readonly missing: string
}

/** One real query per provider, through `web.search`, judged by `WebSearchProviderVerdicts`. */
const providerSearch = (options: ProviderCheckOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: options.cost,
  ledger: options.ledger,
  requires: options.requires,
  run: context =>
    Effect.gen(function* () {
      const config = options.config(context)
      if (config === undefined) return Checks.skipped(options.missing)
      const key = options.provider === 'duckduckgo' || options.provider === 'searxng' ? undefined : `NOTRECODE_SECRET_${options.provider.toUpperCase()}`
      const kernel = yield* makeKernel([
        webToolsPlugin({
          expose: false,
          dns: NodeDns.layer,
          config: { search: { providers: [config] } },
          resolveSecret: ref => Effect.succeed(Redacted.make(context.env[`NOTRECODE_SECRET_${ref}`] ?? '')),
        }),
      ]).pipe(Effect.mapError(failure('the web-tools plugin did not load')))
      const outcome = yield* Effect.result(kernel.invoke(webSearch, { query: defaultQuery, limit: 5 }))
      if (Result.isFailure(outcome)) {
        const message = outcome.failure instanceof WebSearchFailed ? outcome.failure.message : String(outcome.failure)
        return WebSearchProviderVerdicts.refused(message)
          ? Checks.skipped(`${options.provider} would not answer: ${message}`)
          : yield* Effect.fail(failure(`web.search through ${options.provider} failed`)({ message }))
      }
      const found = outcome.success
      yield* Checks.requireThat(found.provider === options.provider, `the hit came from ${found.provider}, not ${options.provider}`)
      const verdict = WebSearchProviderVerdicts.judge({ provider: options.provider, query: defaultQuery, hits: found.results, scrapes: options.scrapes })
      const evidence = found.results.map(hit => `${hit.title} — ${hit.url}`).join('\n')
      if (verdict.status === 'passed') return Checks.passed(key === undefined ? verdict.detail : `${verdict.detail} (one ${key} query)`, evidence)
      if (verdict.status === 'skipped') return Checks.skipped(verdict.detail)
      return yield* Effect.fail(
        new CheckFailure({
          message: verdict.detail,
          hint: 'Run the same query in a browser: a provider that changed its shape needs `plugins/web-tools/src/providers.ts`.',
          evidence,
        }),
      )
    }),
})

/**
 * No key: the HTML endpoint, parsed with parse5. The most useful provider check (it needs nothing installed) and the
 * least stable (its markup is scraped), which is why an empty page is a skip.
 */
const duckduckgoSearch = providerSearch({
  id: 'web-tools/duckduckgo-search',
  title: 'A real DuckDuckGo HTML query through web.search returns normalized hits',
  ledger: 'WT3',
  cost: 'none',
  provider: 'duckduckgo',
  scrapes: true,
  requires: { note: 'network access to html.duckduckgo.com, which answers a captcha from a busy address' },
  config: () => ({ id: 'duckduckgo' }),
  missing: 'no DuckDuckGo config',
})

/** An instance of your own: `NOTRECODE_VERIFY_SEARXNG_URL` names it, and its JSON format must be enabled. */
const searxngSearch = providerSearch({
  id: 'web-tools/searxng-search',
  title: 'A real SearXNG query through web.search returns normalized hits',
  ledger: 'WT3',
  cost: 'none',
  provider: 'searxng',
  scrapes: true,
  requires: { env: ['NOTRECODE_VERIFY_SEARXNG_URL'], note: 'a SearXNG instance with its JSON format enabled' },
  config: context => {
    const url = context.env['NOTRECODE_VERIFY_SEARXNG_URL']
    return url === undefined || url === '' ? undefined : { id: 'searxng', url }
  },
  missing: 'no instance: set NOTRECODE_VERIFY_SEARXNG_URL to a SearXNG URL with its JSON format enabled',
})

/** Tavily's API: one `/search` call, billed to the key's plan. */
const tavilySearch = providerSearch({
  id: 'web-tools/tavily-search',
  title: 'A real Tavily query through web.search returns normalized hits',
  ledger: 'WT3',
  cost: 'tokens',
  provider: 'tavily',
  scrapes: false,
  requires: { env: ['NOTRECODE_SECRET_TAVILY'], note: 'one Tavily search credit' },
  config: () => ({ id: 'tavily', apiKey: 'secret:TAVILY' }),
  missing: 'no key: export NOTRECODE_SECRET_TAVILY',
})

/** Exa's API: one `/search` call with highlights, billed to the key's plan. */
const exaSearch = providerSearch({
  id: 'web-tools/exa-search',
  title: 'A real Exa query through web.search returns normalized hits',
  ledger: 'WT3',
  cost: 'tokens',
  provider: 'exa',
  scrapes: false,
  requires: { env: ['NOTRECODE_SECRET_EXA'], note: 'one Exa search' },
  config: () => ({ id: 'exa', apiKey: 'secret:EXA' }),
  missing: 'no key: export NOTRECODE_SECRET_EXA',
})

/** Every provider check, the order the report lists them: the keyless one first. */
export const webSearchProviderChecks: ReadonlyArray<Check> = [duckduckgoSearch, searxngSearch, tavilySearch, exaSearch]
