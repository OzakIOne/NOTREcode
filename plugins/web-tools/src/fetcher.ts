import { Clock, Duration, Effect, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'
import { type AllowList, checkUrl } from './address-guard.ts'
import type { CacheState, FetchFailureReason, FetchFormat, FetchInput, FetchResult, WebRequestInput, WebRequestResult } from './contracts.ts'
import { maxBytesCeiling, WebFetchFailed } from './contracts.ts'
import type { Extracted } from './html-markdown.ts'

export interface FetchSettings {
  readonly maxBytes: number
  readonly maxChars: number
  readonly timeoutMillis: number
  readonly maxRedirects: number
  readonly allow: AllowList
  /** Responses kept in memory; 0 turns the cache off. */
  readonly cacheEntries: number
  /** How long a cached response is served without asking the server; past it, it is revalidated with its validators. */
  readonly cacheMillis: number
  readonly userAgent: string
}

/** What one fetched URL leaves behind: the decoded body, before any formatting, so every format reuses it. */
interface Fetched {
  readonly finalUrl: string
  readonly status: number
  readonly contentType: string
  readonly body: string
  readonly bytes: number
  readonly truncated: boolean
  readonly redirects: ReadonlyArray<string>
}

interface CacheEntry {
  readonly fetched: Fetched
  readonly etag: string | undefined
  readonly lastModified: string | undefined
  readonly storedAt: number
}

const redirectStatuses = new Set([301, 302, 303, 307, 308])
const settingsHint = 'plugins.builtin.web-tools.config.fetch'

const failure = (url: string, reason: FetchFailureReason, message: string, hint: string) => new WebFetchFailed({ url, reason, message, hint })

const mediaType = (contentType: string) => contentType.split(';')[0]?.trim().toLowerCase() ?? ''

const isHtml = (type: string) => type === 'text/html' || type === 'application/xhtml+xml'

const isTextual = (type: string) =>
  type === '' ||
  type.startsWith('text/') ||
  type.endsWith('+json') ||
  type.endsWith('+xml') ||
  [
    'application/json',
    'application/xml',
    'application/javascript',
    'application/ecmascript',
    'application/x-ndjson',
    'application/yaml',
    'application/toml',
  ].includes(type)

const charsetOf = (contentType: string) => /charset\s*=\s*"?([\w.:-]+)"?/iu.exec(contentType)?.[1]?.toLowerCase() ?? 'utf-8'

const decode = (bytes: Uint8Array, contentType: string) =>
  Effect.try({
    try: () => new TextDecoder(charsetOf(contentType)),
    catch: error => failure('', 'unsupported-content', `unknown charset ${charsetOf(contentType)}: ${String(error)}`, 'The body is decoded as UTF-8 instead.'),
  }).pipe(
    Effect.orElseSucceed(() => new TextDecoder('utf-8')),
    Effect.map(decoder => decoder.decode(bytes)),
  )

/** Reads at most `maxBytes` of the body; reading stops there and the request scope aborts the rest of the transfer. */
const readCapped = Effect.fn('capped read')(function* (response: HttpClientResponse.HttpClientResponse, maxBytes: number) {
  const chunks: Array<Uint8Array> = []
  let size = 0
  let truncated = false
  yield* Stream.runForEachWhile(response.stream, chunk =>
    Effect.sync(() => {
      const room = maxBytes - size
      if (chunk.byteLength > room) {
        chunks.push(chunk.subarray(0, room))
        size += room
        truncated = true
        return false
      }
      chunks.push(chunk)
      size += chunk.byteLength
      return true
    }),
  )

  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { body, truncated }
})

/** `parse5` (through `html-markdown.ts`) loads on the first HTML view, never at boot (plans/03-harness.md "Performance budgets"). */
const formatted = (fetched: Fetched, format: FetchFormat): Effect.Effect<Extracted> => {
  const type = mediaType(fetched.contentType)
  if (format === 'raw' || !isHtml(type)) return Effect.succeed({ title: null, content: fetched.body })
  return Effect.map(
    Effect.promise(() => import('./html-markdown.ts')),
    module => module.htmlToMarkdown({ html: fetched.body, base: fetched.finalUrl, plain: format === 'text' }),
  )
}

/** `web.fetch`: the SSRF-guarded, bounded, cached fetch. One instance per plugin generation owns its cache. */
export const makeFetcher = Effect.fn('fetcher make')(function* (settings: FetchSettings) {
  const client = yield* HttpClient.HttpClient
  const cache = new Map<string, CacheEntry>()

  const remember = (key: string, entry: CacheEntry) => {
    if (settings.cacheEntries === 0) return
    cache.delete(key)
    cache.set(key, entry)
    while (cache.size > settings.cacheEntries) {
      const oldest = cache.keys().next()
      if (oldest.done === true) break
      cache.delete(oldest.value)
    }
  }

  const parseUrl = (raw: string) => {
    if (!URL.canParse(raw)) return Effect.fail(failure(raw, 'invalid-url', `${raw} is not a URL`, 'Pass an absolute http:// or https:// URL.'))
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      return Effect.fail(
        failure(raw, 'invalid-url', `${url.protocol} URLs cannot be fetched`, 'Pass an http:// or https:// URL; read local files with fs.read.'),
      )
    url.hash = ''
    return Effect.succeed(url)
  }

  const guard = (requested: string, url: URL) =>
    Effect.flatMap(checkUrl({ url, allow: settings.allow }), verdict =>
      verdict._tag === 'Allowed'
        ? Effect.void
        : Effect.fail(
            failure(
              requested,
              'blocked',
              `refused to fetch ${url.toString()}: ${verdict.reason}`,
              `Only public addresses are reached. To reach this host on purpose, add "${url.hostname}" (or its CIDR range) to ${settingsHint}.allowHosts.`,
            ),
          ),
    )

  /**
   * The one way out to the network: follows redirects by hand so every hop passes the guard, and answers the response the
   * last hop gave, whatever its status. `headers` are what one hop sends; nothing else about the caller leaves with it, the
   * ids of our own traces included.
   */
  const follow = Effect.fnUntraced(function* (requested: string, start: URL, headers: (hop: number) => ReadonlyMap<string, string>) {
    const scoped = HttpClient.withScope(client)
    const redirects: Array<string> = []
    let url = start
    for (;;) {
      yield* guard(requested, url)
      const request = HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders([['user-agent', settings.userAgent], ...headers(redirects.length)]))
      const response = yield* scoped.execute(request).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(error => failure(requested, 'network', `fetching ${url.host} failed: ${error.message}`, 'Check the URL and the network, then retry.')),
      )
      const location = response.headers['location']
      if (!redirectStatuses.has(response.status) || location === undefined) return { response, url, redirects }
      if (redirects.length >= settings.maxRedirects)
        return yield* failure(
          requested,
          'too-many-redirects',
          `${requested} redirected more than ${settings.maxRedirects} times`,
          `Fetch the last URL directly (${url.toString()}), or raise ${settingsHint}.maxRedirects.`,
        )
      const next = URL.canParse(location, url) ? new URL(location, url) : undefined
      if (next === undefined || (next.protocol !== 'http:' && next.protocol !== 'https:'))
        return yield* failure(requested, 'invalid-url', `${url.host} redirected to an invalid location`, 'Open the URL in a browser to see where it leads.')
      next.hash = ''
      redirects.push(next.toString())
      url = next
    }
  })

  const readBody = (requested: string, url: URL, response: HttpClientResponse.HttpClientResponse, maxBytes: number) =>
    readCapped(response, maxBytes).pipe(
      Effect.mapError(error => failure(requested, 'network', `reading ${url.host} failed: ${error.message}`, 'Retry; the server closed the connection.')),
    )

  /** `cached` adds its validators to the first request only. */
  const download = (requested: string, start: URL, cached: CacheEntry | undefined) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { response, url, redirects } = yield* follow(requested, start, hop => {
          const headers = new Map([['accept', 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5']])
          if (hop === 0 && cached?.etag !== undefined) headers.set('if-none-match', cached.etag)
          if (hop === 0 && cached?.lastModified !== undefined) headers.set('if-modified-since', cached.lastModified)
          return headers
        })
        if (response.status === 304 && cached !== undefined && redirects.length === 0) return { _tag: 'NotModified' as const, response }
        if (response.status >= 400)
          return yield* failure(
            requested,
            'http-status',
            `${url.host} answered HTTP ${response.status}`,
            response.status === 401 || response.status === 403
              ? 'The page needs a login web.fetch does not have; find a public source.'
              : 'Check the URL, or search for the page with web.search.',
          )
        const contentType = response.headers['content-type'] ?? ''
        const type = mediaType(contentType)
        if (!isTextual(type) && !isHtml(type))
          return yield* failure(
            requested,
            'unsupported-content',
            `${url.toString()} is ${type}, not text`,
            'web.fetch reads HTML, text, JSON and XML. Download binary files with a shell command instead.',
          )
        const read = yield* readBody(requested, url, response, settings.maxBytes)
        const fetched: Fetched = {
          finalUrl: url.toString(),
          status: response.status,
          contentType,
          body: yield* decode(read.body, contentType),
          bytes: read.body.byteLength,
          truncated: read.truncated,
          redirects,
        }

        return { _tag: 'Fetched' as const, fetched, etag: response.headers['etag'], lastModified: response.headers['last-modified'] }
      }),
    ).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' }))

  const answer = (fetched: Fetched, cache: CacheState) => ({ fetched, cache })

  const load = (requested: string, url: URL, fresh: boolean) =>
    Effect.gen(function* () {
      const key = url.toString()
      const now = yield* Clock.currentTimeMillis
      const cached = settings.cacheEntries === 0 ? undefined : cache.get(key)
      if (cached !== undefined && !fresh && now - cached.storedAt < settings.cacheMillis) {
        remember(key, cached)
        return answer(cached.fetched, 'hit')
      }
      const usable = cached !== undefined && (cached.etag !== undefined || cached.lastModified !== undefined) ? cached : undefined
      const outcome = yield* download(requested, url, usable)
      if (outcome._tag === 'NotModified' && usable !== undefined) {
        remember(key, { ...usable, storedAt: now })
        return answer(usable.fetched, 'revalidated')
      }
      if (outcome._tag === 'NotModified')
        return yield* failure(requested, 'http-status', `${url.host} answered 304 to an unconditional request`, 'Retry with fresh: true.')

      remember(key, { fetched: outcome.fetched, etag: outcome.etag, lastModified: outcome.lastModified, storedAt: now })
      return answer(outcome.fetched, 'miss')
    })

  const inTime = (requested: string, url: URL) =>
    Effect.timeoutOrElse({
      duration: Duration.millis(settings.timeoutMillis),
      orElse: () =>
        Effect.fail(
          failure(
            requested,
            'timeout',
            `${url.host} did not answer within ${settings.timeoutMillis} ms`,
            `Retry later, or raise ${settingsHint}.timeoutMillis.`,
          ),
        ),
    })

  /** `web.request`: one guarded GET, its status and its bytes as they came. Nothing is cached, decoded or cut silently. */
  const request = (input: WebRequestInput) =>
    Effect.gen(function* () {
      const url = yield* parseUrl(input.url)
      const maxBytes = Math.min(input.maxBytes ?? settings.maxBytes, maxBytesCeiling)
      const answered = yield* Effect.scoped(
        Effect.gen(function* () {
          const reached = yield* follow(input.url, url, () => new Map([['accept', input.accept]]))
          const read = yield* readBody(input.url, reached.url, reached.response, maxBytes)

          return { ...reached, ...read }
        }),
      ).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' }), inTime(input.url, url))
      yield* Effect.annotateCurrentSpan({ status: answered.response.status, bytes: answered.body.byteLength, redirects: answered.redirects.length })

      const result: WebRequestResult = {
        finalUrl: answered.url.toString(),
        status: answered.response.status,
        contentType: answered.response.headers['content-type'] ?? '',
        link: answered.response.headers['link'] ?? null,
        body: answered.body,
        truncated: answered.truncated,
        untrusted: true,
      }
      return result
    }).pipe(Effect.withSpan('web request'))

  const fetch = (input: FetchInput) =>
    Effect.gen(function* () {
      const url = yield* parseUrl(input.url)
      yield* Effect.annotateCurrentSpan({ host: url.host })
      const loaded = yield* load(input.url, url, input.fresh === true).pipe(inTime(input.url, url))
      const format = input.format ?? 'markdown'
      const view = yield* formatted(loaded.fetched, format)
      const maxChars = Math.min(input.maxChars ?? settings.maxChars, settings.maxChars)
      const cut = view.content.length > maxChars
      yield* Effect.annotateCurrentSpan({
        status: loaded.fetched.status,
        bytes: loaded.fetched.bytes,
        redirects: loaded.fetched.redirects.length,
        cache: loaded.cache,
      })

      const result: FetchResult = {
        url: input.url,
        finalUrl: loaded.fetched.finalUrl,
        status: loaded.fetched.status,
        contentType: loaded.fetched.contentType,
        title: view.title,
        format,
        content: cut ? view.content.slice(0, maxChars) : view.content,
        bytes: loaded.fetched.bytes,
        truncated: loaded.fetched.truncated || cut,
        redirects: loaded.fetched.redirects,
        cache: loaded.cache,
        untrusted: true,
      }
      return result
    }).pipe(Effect.withSpan('web fetch'))

  return { fetch, request }
})
