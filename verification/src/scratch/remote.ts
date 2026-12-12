import { Effect, FileSystem, Option, Path, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { createServer } from 'vite'
import { webViteConfig } from '../../../apps/web/src/vite-config.ts'
import { ScratchFailure } from './instance.ts'
import { PageMeta } from './page-meta.ts'
import { UsageError } from './usage.ts'

/**
 * A remote installation a capture drives: the address `mao serve` prints on another machine, or a web page that already
 * serves the app. The token is resolved from `secret:ALIAS` and stays in `Redacted`, so no log, JSON line or error ever
 * prints it.
 */
export interface RemoteTarget {
  /** The web app's address when the page serves it, else the transport's `http(s)://` origin. */
  readonly url: string
  readonly wsUrl: string
  /** The page to open, when `--url` already is the app; `undefined` means the repo's app is served locally. */
  readonly webUrl: string | undefined
  readonly token: Option.Option<Redacted.Redacted<string>>
  /** Whether the served page declares its own transport and token (nothing to inject). */
  readonly pageConnected: boolean
}

export type RemoteProbe = { readonly kind: 'page'; readonly wsUrl: string | undefined; readonly token: string | undefined } | { readonly kind: 'transport' }

/** `http(s)://host[:port]` → its WebSocket address, the one the transport serves on the same port. */
const wsUrlOf = (url: string) => {
  const parsed = new URL(url)
  return `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`
}

const reachFailure = (url: string) => (error: { readonly message: string }) =>
  new ScratchFailure({
    message: `could not reach ${url}: ${error.message}`,
    hint: 'Start `mao serve` there (or check the address and the network, e.g. Tailscale), then retry.',
  })

/** The environment variable a `secret:ALIAS` reads, matching the runtime's own rule. */
const tokenVariable = (alias: string) => `NOTRECODE_SECRET_${alias.toUpperCase()}`

const normalizeRemoteUrl = (raw: string) =>
  Effect.gen(function* () {
    const trimmed = raw.trim().replace(/\/+$/u, '')
    const invalid = (problem: string) =>
      new UsageError({
        message: `--url ${raw} ${problem}`,
        hint: 'Pass the http(s) address `mao serve` printed on the remote machine (e.g. http://100.64.0.5:3080), or the web URL serving that app.',
      })
    if (trimmed === '') return yield* invalid('is empty')
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return yield* invalid('is not a URL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return yield* invalid('is not http(s)')
    return trimmed
  })

/**
 * `--token secret:ALIAS` → the variable named by that alias. A literal token is refused: it would land in the process
 * list and in the shell history, so the flag carries a reference and the value comes from the environment.
 */
const resolveToken = (options: { readonly flag: string | undefined; readonly env: Readonly<Record<string, string | undefined>> }) =>
  Effect.gen(function* () {
    if (options.flag === undefined) return Option.none<Redacted.Redacted<string>>()
    if (!options.flag.startsWith('secret:'))
      return yield* new UsageError({
        message: '--token takes a secret reference, not the token itself',
        hint: 'Pass --token secret:ALIAS and export NOTRECODE_SECRET_ALIAS=<token from the remote server’s server.tokens>; the value never goes on the command line.',
      })
    const alias = options.flag.slice('secret:'.length)
    if (alias === '')
      return yield* new UsageError({
        message: '--token secret: names no alias',
        hint: 'Pass --token secret:ALIAS, then export NOTRECODE_SECRET_ALIAS=<token> on this machine.',
      })
    const variable = tokenVariable(alias)
    const value = options.env[variable]
    if (value === undefined || value === '')
      return yield* new UsageError({
        message: `--token secret:${alias} needs ${variable}, which is not set`,
        hint: `export ${variable}=<a token from the remote server’s server.tokens>, then retry; the value stays in the environment.`,
      })
    return Option.some(Redacted.make(value))
  })

/** Reads the page once: an app answers HTML, a `mao serve` answers its transport body (usually 404 JSON). */
const httpProbe = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client
      .execute(HttpClientRequest.get(url))
      .pipe(
        Effect.timeoutOption('10 seconds'),
        Effect.mapError(reachFailure(url)),
        Effect.flatMap(Option.match({ onNone: () => Effect.fail(reachFailure(url)({ message: 'no answer within 10 s' })), onSome: Effect.succeed })),
      )
    const body = yield* response.text.pipe(Effect.mapError(reachFailure(url)))
    return Remote.classify({ status: response.status, contentType: response.headers['content-type'], body })
  }).pipe(Effect.provide(FetchHttpClient.layer))

const verifyToken = (options: { readonly url: string; readonly token: Redacted.Redacted<string> }) =>
  Effect.gen(function* () {
    const info = yield* Remote.invoke({ url: options.url, token: Redacted.value(options.token), operation: 'runtime.info', input: {} })
    if (!Schema.is(Schema.Struct({ profile: Schema.String }))(info))
      return yield* new ScratchFailure({
        message: `${options.url} answered runtime.info with a value this verifier cannot read`,
        hint: 'The server and this verifier must run the same version; restart `mao serve` there and retry.',
      })
    return info.profile
  })

/** The remote installation's own helpers: one namespace, because they all speak to the same `mao serve`. */
export class Remote {
  /** `http(s)://host[:port]` → its WebSocket address, the one the transport serves on the same port. */
  static readonly wsUrlOf = wsUrlOf

  static readonly tokenVariable = tokenVariable

  static readonly normalizeUrl = normalizeRemoteUrl

  static readonly resolveToken = resolveToken

  static readonly httpProbe = httpProbe

  /**
   * Where a capture's local copy of the app caches its pre-bundled dependencies. Vite keys that cache on a hash that
   * includes its plugin names, and deletes the directory it resolves whenever a server with another hash starts from the
   * same root: the repo's `node_modules/.vite` is shared by the dev entry and by test servers, so a capture there loses
   * its bundle to a 504 the moment another server starts, and the page never boots. A fresh directory per capture, under
   * the system temp dir and removed with the capture, keeps the sweep to itself; re-pre-bundling costs one cold start.
   */
  static readonly captureCacheDir = (options: { readonly directory: string; readonly tag: string }) => `${options.directory}/maocode-verify-vite-${options.tag}`

  /**
   * A `mao serve` answer may be a page (its built-in web app) or the transport's own body (404 JSON); a separately
   * served web app is a page too. A page that carries its own `maocode-ws`/`maocode-token` connects by itself; one that
   * does not gets them injected from `--token`. A page carrying `maocode-served` is the installation's *own* build, which
   * signs in through that origin at a login session a capture has none of: it is reached through its transport instead,
   * so the repo's app can be served locally against it.
   */
  static readonly classify = (response: { readonly status: number; readonly contentType: string | undefined; readonly body: string }): RemoteProbe => {
    const html = response.status === 200 && (response.contentType ?? '').includes('text/html') && /<html[\s>]/iu.test(response.body)
    if (!html) return { kind: 'transport' }
    const connection = PageMeta.readConnectionMeta(response.body)
    if (connection.wsUrl !== undefined && connection.token !== undefined) return { kind: 'page', ...connection }
    // The installation's own build carries `maocode-served` and signs in at that origin; a capture has no session there,
    // so it reaches the installation through the transport the caller gave.
    if (/<meta[^>]*\bname=["']maocode-served["']/iu.test(response.body)) return { kind: 'transport' }
    return { kind: 'page', ...connection }
  }

  /** One `POST /invoke/<id>` on the remote transport, with the token as a bearer. Never includes the token in a failure. */
  static readonly invoke = (options: {
    readonly url: string
    readonly token: string
    readonly operation: string
    readonly input: unknown
  }): Effect.Effect<unknown, ScratchFailure> =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const request = HttpClientRequest.post(`${options.url}/invoke/${options.operation}`).pipe(
        HttpClientRequest.setHeader('authorization', `Bearer ${options.token}`),
        HttpClientRequest.bodyText(JSON.stringify(options.input), 'application/json'),
      )
      const response = yield* client.execute(request).pipe(
        Effect.timeoutOption('30 seconds'),
        Effect.mapError(reachFailure(options.url)),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(reachFailure(options.url)({ message: 'no answer within 30 s' })),
            onSome: Effect.succeed,
          }),
        ),
      )
      const body = yield* response.json.pipe(Effect.mapError(reachFailure(options.url)))
      if (response.status !== 200)
        return yield* new ScratchFailure({
          message: `${options.operation} on ${options.url} answered HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}`,
          hint: 'Check that token against the remote server’s server.tokens, and that the remote serves that operation in server.expose.',
        })
      return body
    }).pipe(Effect.provide(FetchHttpClient.layer))

  /**
   * Turns `--url`/`--token` into what a capture needs. A page that already serves the app is opened as is; a transport
   * address (what `mao serve` prints, no page) gets the repo's web app served locally against it, so the capture shows
   * the remote installation in the same desktop and phone frames.
   */
  static readonly resolve = (options: {
    readonly url: string
    readonly tokenFlag: string | undefined
    readonly env: Readonly<Record<string, string | undefined>>
    /** Test seam: the page read, instead of a real request. */
    readonly probe?: Effect.Effect<RemoteProbe, ScratchFailure>
    /** Test seam: the token check that a transport-only target runs before a capture. */
    readonly verify?: Effect.Effect<void, ScratchFailure>
  }): Effect.Effect<RemoteTarget, UsageError | ScratchFailure> =>
    Effect.gen(function* () {
      const url = yield* normalizeRemoteUrl(options.url)
      const token = yield* resolveToken({ flag: options.tokenFlag, env: options.env })
      const probe = yield* options.probe ?? httpProbe(url)
      if (probe.kind === 'page') {
        const pageToken = probe.token === undefined ? Option.none<Redacted.Redacted<string>>() : Option.some(Redacted.make(probe.token))
        const effective = Option.isSome(token) ? token : pageToken
        if ((probe.wsUrl === undefined || probe.token === undefined) && Option.isNone(effective))
          return yield* new UsageError({
            message: `the page at ${url} does not carry its own maocode-ws/maocode-token, and no --token was given`,
            hint: 'Pass --token secret:ALIAS so the capture can inject that connection; export NOTRECODE_SECRET_ALIAS=<a token from the remote server’s server.tokens>.',
          })
        return {
          url,
          wsUrl: probe.wsUrl ?? wsUrlOf(url),
          webUrl: url,
          token: effective,
          pageConnected: probe.wsUrl !== undefined && probe.token !== undefined,
        } satisfies RemoteTarget
      }
      if (Option.isNone(token))
        return yield* new UsageError({
          message: `the remote installation at ${url} needs a token`,
          hint: 'Pass --token secret:ALIAS and export NOTRECODE_SECRET_ALIAS=<a token from that server’s server.tokens>; the value is never printed.',
        })
      const origin = new URL(url).origin
      yield* options.verify ?? verifyToken({ url: origin, token: token.value }).pipe(Effect.asVoid)
      return { url: origin, wsUrl: wsUrlOf(origin), webUrl: undefined, token, pageConnected: false } satisfies RemoteTarget
    })

  /**
   * The repo's web app on a loopback port, wired to the remote transport through the meta tags the page reads. One server
   * per capture; closing it stops Vite. Used when `--url` is a transport (a `mao serve` address), which serves no page.
   */
  static readonly serveWebApp = (options: {
    readonly target: RemoteTarget
    readonly token: Redacted.Redacted<string>
    readonly webRoot: string
    /** This capture's own Vite cache: its pre-bundled dependencies, never one the app's own servers sweep. */
    readonly cacheDir: string
  }) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          const base = webViteConfig({ root: options.webRoot })
          const server = await createServer({
            ...base,
            plugins: [
              ...(base.plugins ?? []),
              {
                name: 'maocode-verify-remote',
                transformIndexHtml: () => [
                  { tag: 'meta', attrs: { name: 'maocode-ws', content: options.target.wsUrl }, injectTo: 'head' },
                  { tag: 'meta', attrs: { name: 'maocode-server', content: options.target.url }, injectTo: 'head' },
                  { tag: 'meta', attrs: { name: 'maocode-token', content: Redacted.value(options.token) }, injectTo: 'head' },
                ],
              },
            ],
            cacheDir: options.cacheDir,
            server: { ...base.server, host: '127.0.0.1', port: 0, strictPort: false },
          })
          await server.listen()
          const address = server.httpServer?.address()
          const port = address !== null && typeof address === 'object' ? address.port : 0
          return { server, url: `http://127.0.0.1:${port}` }
        },
        catch: error =>
          new ScratchFailure({
            message: `the local web app did not start: ${error instanceof Error ? error.message : String(error)}`,
            hint: 'Run `pnpm install`, then retry; the repo’s web app is served locally to reach the remote transport.',
          }),
      }),
      opened => Effect.promise(() => opened.server.close()),
    ).pipe(Effect.map(opened => opened.url))

  /** Where a remote capture writes its files when `--evidence` is not given. */
  static readonly evidenceDirectory = (resultsRoot: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      return path.join(resultsRoot, new Date().toISOString().replace(/[:.]/gu, '-'))
    })

  /** The directories a remote capture needs before it writes a transcript or a PNG there. */
  static readonly prepareEvidence = (directory: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(
        Effect.mapError(
          error =>
            new ScratchFailure({
              message: `could not create the evidence directory ${directory}: ${error.message}`,
              hint: 'Check --evidence, or the permissions of verification/results.',
            }),
        ),
      )
      return directory
    })
}
