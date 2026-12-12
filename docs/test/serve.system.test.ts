import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Deferred, Effect, Layer, Path, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const platform = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)

const fetchPage = (url: string) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).get(url)
    return { status: response.status, contentType: response.headers['content-type'], body: yield* response.text }
  }).pipe(Effect.orDie)

/**
 * `node docs/src/serve.ts --port 0`, killed when the scope closes: the URL from the line it prints once listening, and
 * the `browser:` line that follows it (what it did about opening a tab).
 */
const servingDocs = (env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const script = path.join(import.meta.dirname, '..', 'src', 'serve.ts')
    const child = yield* spawner.spawn(ChildProcess.make(host.execPath, [script, '--port', '0'], { stdin: 'ignore', env, extendEnv: true }))
    const browser = yield* Deferred.make<string>()
    yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
    const url = yield* Deferred.make<string>()
    const reading = child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(line =>
        Effect.gen(function* () {
          if (line.startsWith('browser: ')) yield* Deferred.succeed(browser, line)
          const address = /^docs: (http:\/\/\S+)/u.exec(line)?.[1]
          if (address !== undefined) yield* Deferred.succeed(url, address)
        }),
      ),
    )
    yield* Effect.forkScoped(reading)
    const base = yield* Effect.raceFirst(
      Deferred.await(url),
      child.exitCode.pipe(Effect.flatMap(code => Effect.fail(new Error(`docs/src/serve.ts exited with ${code} before printing a URL`)))),
    )
    return { base, browser: Deferred.await(browser) }
  })

describe('pnpm run docs:serve', () => {
  // A real process on a real socket. A missing docs/site/dist is built first (mao boots + astro build): tens of seconds.
  it.live(
    'serves the built site from a free port: pages with and without a trailing slash, the 404 page, no escape from the root',
    () =>
      Effect.gen(function* () {
        const { base } = yield* servingDocs({ NOTRECODE_OPEN: '0' })
        const index = yield* fetchPage(`${base}/`)
        assert.strictEqual(index.status, 200, `${base}/: ${index.body.slice(0, 200)}`)
        assert.strictEqual(index.contentType, 'text/html; charset=utf-8')
        assert.match(index.body, /<title>Overview \| maocode<\/title>/u)
        const reference = yield* fetchPage(`${base}/reference/operations/`)
        assert.strictEqual(reference.status, 200)
        assert.match(reference.body, /<title>Operations \| maocode<\/title>/u)
        const catalog = yield* fetchPage(`${base}/catalog/goals`)
        assert.strictEqual(catalog.status, 200)
        assert.match(catalog.body, /<title>goals \| maocode<\/title>/u)
        const missing = yield* fetchPage(`${base}/nope/`)
        assert.strictEqual(missing.status, 404)
        assert.match(missing.body, /<title>404 \| maocode<\/title>/u)
        // `%2f` keeps the client from resolving the dots itself, so the server sees `../../package.json`.
        const escape = yield* fetchPage(`${base}/..%2f..%2fpackage.json`)
        assert.strictEqual(escape.status, 400)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    240_000,
  )

  // Two more server processes: one told to open a browser (BROWSER=/usr/bin/true, so no real browser starts), one from a pipe.
  it.live(
    'opens the browser when asked (NOTRECODE_OPEN=1, BROWSER picks the command) and never from a pipe by default',
    () =>
      Effect.gen(function* () {
        const asked = yield* Effect.scoped(Effect.flatMap(servingDocs({ NOTRECODE_OPEN: '1', BROWSER: '/usr/bin/true' }), served => served.browser))
        assert.match(asked, /^browser: opened http:\/\/127\.0\.0\.1:\d+ /u)
        const piped = yield* Effect.scoped(Effect.flatMap(servingDocs({ BROWSER: '/usr/bin/true' }), served => served.browser))
        assert.strictEqual(piped, 'browser: not opened (not started from a terminal; NOTRECODE_OPEN=1 opens it)')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
