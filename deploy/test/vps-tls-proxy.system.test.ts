import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, beforeAll, describe, it } from '@effect/vitest'
import { Runtime } from '@maocode/runtime'
import { threadsCreate, threadsList } from '@maocode/threads/contracts'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Option, Ref, Schema, Scope, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { vpsLayer } from '../src/vps.ts'

/**
 * The controlled half of plans/17 D6: a real `vpsLayer` behind a real TLS reverse proxy, on this machine. Caddy
 * terminates TLS with a CA it generates for this run (`fixtures/vps-tls-proxy/Caddyfile`) and forwards to the runtime on
 * loopback; the client that reaches it trusts that one CA and nothing else. What this does not prove — a provisioned
 * host, public DNS, a production certificate, a firewall — is listed in `fixtures/vps-tls-proxy/README.md`.
 */

/** The one token the scratch installation mints (`secret:VPS`, resolved from `NOTRECODE_SECRET_VPS`). */
const token = 'vps-token-4f2a'
/** A bearer nobody minted: the 401 the transport must answer before it touches a thread. */
const invalidToken = 'synthetic-invalid-bearer'
const config = { server: { port: 0, tokens: [{ token: 'secret:VPS', participant: { id: 'alice', kind: 'human' } }] } }

/** `deploy/test/vps-tls-proxy.system.test.ts` → the checkout root, which is the client child's working directory. */
const repoRoot = `${import.meta.dirname}/../..`
const fixture = `${import.meta.dirname}/fixtures/vps-tls-proxy/Caddyfile`
/** Caddy's readiness signal: the proxy serves once its internal issuer has handed out the site certificate. */
const issuedLine = 'certificate obtained successfully'
/** The one line of the fixture the mutated case changes: upgrade forwarding is what a WebSocket needs and HTTP does not. */
const upgrade = 'reverse_proxy {$NOTRECODE_UPSTREAM}'

interface Proxy {
  /** `https://localhost:<port>`: the origin a browser or another machine's client would use, not the runtime's address. */
  readonly url: string
  readonly wsUrl: string
  /** The root CA this run generated. It is the only trust the client gets, and it dies with the scratch directory. */
  readonly ca: string
}

interface Target {
  readonly http: string
  readonly ws: string
}

/** What a child process that ran to completion left behind, and what a test that fails on it needs to quote. */
interface Ran {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** The layers a case's effect needs: a spawner and a scope for the processes, the HTTP client for the runtime's own calls. */
type Harness = ChildProcessSpawner.ChildProcessSpawner | Scope.Scope

/** A child process run to completion: its exit code and both streams, in full. */
const run = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly cwd?: string
}): Effect.Effect<Ran, unknown, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(options.command, options.args, {
      cwd: options.cwd ?? repoRoot,
      stdin: 'ignore',
      extendEnv: true,
      env: options.env ?? {},
    })
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
      { concurrency: 'unbounded' },
    )
    return { exitCode: Number(exitCode), stdout, stderr }
  }).pipe(Effect.scoped)

/**
 * A prebuilt Caddy: the one on `PATH`, else the one Nix builds — the same two-step `windows-install.test.ts` takes to
 * PowerShell, so a checkout with neither still compiles this file. A machine with neither cannot run the proof at all,
 * and each case names that in its skip reason rather than passing quietly.
 */
const findCaddy = Effect.gen(function* () {
  const onPath = yield* Effect.option(run({ command: 'caddy', args: ['version'] }))
  if (Option.isSome(onPath) && onPath.value.exitCode === 0) return Option.some('caddy')
  const built = yield* Effect.option(run({ command: 'nix', args: ['build', 'nixpkgs#caddy', '--no-link', '--print-out-paths'] }))
  if (Option.isNone(built) || built.value.exitCode !== 0) return Option.none<string>()
  const command = `${built.value.stdout.trim()}/bin/caddy`
  const version = yield* Effect.option(run({ command, args: ['version'] }))
  return Option.isSome(version) && version.value.exitCode === 0 ? Option.some(command) : Option.none<string>()
})

/**
 * The Caddy this run uses, filled by the `beforeAll` in the suite below: importing this file must cost nothing, and a
 * `nix build` at module load made every collection of the system project pay for a proxy it may never start.
 */
let caddy: string | undefined

/** Why a case cannot run here, in the words a person needs to unblock it. */
const noCaddy = 'no Caddy on this machine: install `caddy`, or Nix (`nix build nixpkgs#caddy --no-link`), and run this file on a machine that has one'

/**
 * The client the proxy is proved with. One process per target, so the trust it has is the trust it starts with:
 * `NODE_EXTRA_CA_CERTS` names the CA the proxy generated for this run and nothing else was added. `-e` from the checkout
 * root resolves the packages the way their own tests do, and the answer is one JSON line: a call that failed says so
 * instead of failing the process, so a proxy that drops one route still reports the others.
 */
const clientScript = (target: Target & { readonly token: string; readonly invalidToken: string }) => `
import { connect } from '@maocode/transport/client'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Effect } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'

const target = ${JSON.stringify(target)}

const attempt = effect => Effect.match(effect, {
  onFailure: error => ({ ok: null, failed: error._tag ?? String(error) }),
  onSuccess: ok => ({ ok, failed: null }),
})

const http = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient
  const invoke = bearer => Effect.gen(function* () {
    const request = HttpClientRequest.post(target.http + '/invoke/threads.list').pipe(
      HttpClientRequest.bodyText('{}', 'application/json'),
      HttpClientRequest.setHeader('authorization', 'Bearer ' + bearer),
    )
    const response = yield* client.execute(request)
    return { status: response.status, body: yield* response.json }
  })
  const health = yield* client.execute(HttpClientRequest.get(target.http + '/health'))
  return {
    health: { status: health.status, body: yield* health.json },
    list: yield* invoke(target.token),
    invalid: yield* invoke(target.invalidToken),
  }
}).pipe(Effect.provide(FetchHttpClient.layer))

const ws = Effect.gen(function* () {
  const client = yield* connect(target.ws, { token: target.token })
  return { participant: client.participant, list: yield* client.invokeById('threads.list', {}) }
}).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor), Effect.scoped)

const refused = Effect.gen(function* () {
  return (yield* connect(target.ws, { token: target.invalidToken })).participant
}).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor), Effect.scoped)

const answer = await Effect.runPromise(Effect.gen(function* () {
  return { http: yield* attempt(http), ws: yield* attempt(ws), wsInvalid: yield* attempt(refused) }
}))
console.log(JSON.stringify(answer))
`

const Status = Schema.Struct({ status: Schema.Number, body: Schema.Json })
const Answer = Schema.Struct({
  http: Schema.Struct({
    ok: Schema.NullOr(Schema.Struct({ health: Status, list: Status, invalid: Status })),
    failed: Schema.NullOr(Schema.String),
  }),
  ws: Schema.Struct({
    ok: Schema.NullOr(Schema.Struct({ participant: Schema.Json, list: Schema.Json })),
    failed: Schema.NullOr(Schema.String),
  }),
  wsInvalid: Schema.Struct({ ok: Schema.NullOr(Schema.Json), failed: Schema.NullOr(Schema.String) }),
})
type Answer = typeof Answer.Type

/**
 * One client process against `target`, with `ca` as its only extra trust: the same script for a direct address and a
 * proxied one, which is what makes their answers comparable.
 */
const runClient = (options: { readonly target: Target; readonly ca?: string }): Effect.Effect<Answer, unknown, Harness> =>
  Effect.gen(function* () {
    const child = yield* run({
      command: 'node',
      args: ['--input-type=module', '-e', clientScript({ ...options.target, token, invalidToken })],
      // `undefined` deletes the variable, so a case that proves the CA is required cannot inherit one from the runner.
      env: { NODE_EXTRA_CA_CERTS: options.ca },
    })
    assert.strictEqual(child.exitCode, 0, `the client process finished: ${child.stderr}`)
    return Schema.decodeUnknownSync(Answer)(JSON.parse(child.stdout))
  })

/** The attempt that answered, or a failure naming what the proxy or its TLS stack said instead. */
const answered = <A>(attempt: { readonly ok: A | null; readonly failed: string | null }, what: string): A =>
  attempt.ok ?? assert.fail(`${what} instead of answering: ${attempt.failed ?? 'no answer'}`)

/** The page a `threads.list` body carries, decoded once at this boundary. */
const pageOf = (body: Schema.Json) => Schema.decodeUnknownSync(threadsList.output)(body)

/** Boots the VPS layer on `home` exactly as the deployed process does (`deploy/src/vps.ts`), for the duration of `use`. */
const withVps = <A, E, R>(options: {
  readonly home: string
  readonly use: (session: { readonly url: string; readonly wsUrl: string }) => Effect.Effect<A, E, R>
}) =>
  Effect.gen(function* () {
    const runtime = yield* Runtime
    const server = Option.getOrThrow(runtime.server)
    return yield* options.use({ url: server.url, wsUrl: server.wsUrl })
  }).pipe(
    Effect.provide(
      vpsLayer().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home, NOTRECODE_SECRET_VPS: token } })))),
    ),
  )

/**
 * Runs Caddy on `options.caddyfile`, reverse-proxying `options.upstream`, and hands `use` the origin it serves. Nothing
 * sleeps: the proxy is ready on the log line that says its certificate was issued, its port comes from the line Caddy
 * logs for the port the kernel picked, its state lives under `options.home`, and the case's scope stops Caddy before that
 * directory is removed.
 */
const withProxy = <A, E, R>(options: {
  readonly caddyfile: string
  readonly upstream: string
  readonly home: string
  readonly use: (proxy: Proxy) => Effect.Effect<A, E, R>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const command = caddy ?? assert.fail('no Caddy on this machine: install `caddy`, or Nix (`nix build nixpkgs#caddy --no-link`)')
    // Caddy writes its CA, its certificate and its autosave under these roots: both must exist before it starts.
    const data = `${options.home}/data`
    yield* fs.makeDirectory(data, { recursive: true })
    yield* fs.makeDirectory(`${options.home}/config`, { recursive: true })
    // The proxy lives as long as the case: its scope ends by stopping Caddy, before the scratch directory it wrote to goes.
    const child = yield* Effect.acquireRelease(
      ChildProcess.make(command, ['run', '--config', options.caddyfile, '--adapter', 'caddyfile'], {
        cwd: options.home,
        stdin: 'ignore',
        extendEnv: true,
        // The upstream is the only input the Caddyfile takes; both XDG roots keep the CA and the certificate in the scratch.
        env: { NOTRECODE_UPSTREAM: options.upstream, XDG_DATA_HOME: data, XDG_CONFIG_HOME: `${options.home}/config` },
      }),
      child => Effect.ignore(child.kill({ killSignal: 'SIGTERM', forceKillAfter: '2 seconds' })),
    )
    // Caddy logs one JSON object per line. The trace is kept so a proxy that never came up says why it did not.
    const trace = yield* Ref.make('')
    const bound = yield* Deferred.make<string>()
    const ready = yield* Deferred.make<void>()
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line =>
        Effect.gen(function* () {
          yield* Ref.update(trace, seen => `${seen}${line}\n`)
          if (line.includes('actual_address')) yield* Deferred.succeed(bound, line).pipe(Effect.asVoid)
          if (line.includes(issuedLine)) yield* Deferred.succeed(ready, undefined).pipe(Effect.asVoid)
        }),
      ),
      Effect.forkScoped,
    )
    if (Option.isNone(yield* Deferred.await(ready).pipe(Effect.timeoutOption('20 seconds')))) {
      return yield* Effect.die(
        new Error(
          `Caddy did not finish starting on ${options.caddyfile}, so the proxy served nothing. ` +
            'Run the same Caddyfile by hand (`caddy run --config <file>`) and read the failing line. It logged:\n' +
            (yield* Ref.get(trace)),
        ),
      )
    }
    const listening = Option.getOrThrow(yield* Deferred.await(bound).pipe(Effect.timeoutOption('5 seconds')))
    // A proxy bound to every interface is a public listener: the fixture pins loopback, and this asserts it stayed pinned.
    const port = /"actual_address":"127\.0\.0\.1:(\d+)"/.exec(listening)?.[1] ?? assert.fail(`the proxy bound loopback: ${listening}`)
    const ca = `${data}/caddy/pki/authorities/local/root.crt`
    assert.isTrue(yield* fs.exists(ca), `this run generated its own CA at ${ca}`)
    return yield* options.use({ url: `https://localhost:${port}`, wsUrl: `wss://localhost:${port}`, ca })
  })

/** The `host:port` a runtime bound, which is what a `reverse_proxy` upstream names. */
const upstreamOf = (url: string) => url.replace(/^https?:\/\//u, '')

const post = (options: { readonly url: string; readonly operation: string; readonly body: Schema.Json }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${options.url}/invoke/${options.operation}`).pipe(
      HttpClientRequest.bodyText(JSON.stringify(options.body), 'application/json'),
      HttpClientRequest.setHeader('authorization', `Bearer ${token}`),
    )
    const response = yield* client.execute(request)
    return { status: response.status, body: yield* response.json }
  })

/** A fresh scratch installation per case: its own `config.json`, its own SQLite database, its own CA. */
const scratchHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-vps-tls-' })
  yield* fs.writeFileString(`${home}/config.json`, JSON.stringify(config))
  return home
})

/** Creates the one thread every list below must carry, over the runtime's own address, before a proxy is involved. */
const seedThread = (url: string) =>
  Effect.gen(function* () {
    const created = yield* post({ url, operation: threadsCreate.id, body: { title: 'Fix login', project: 'p1' } })
    assert.strictEqual(created.status, 200, `threads.create answered: ${JSON.stringify(created.body)}`)
    return Schema.decodeUnknownSync(threadsCreate.output)(created.body)
  })

/**
 * The fixture with upgrade forwarding dropped: the named temporary mutation. HTTP keeps working through it and the
 * WebSocket does not, which is what makes the WebSocket assertion below the one that proves the forwarding.
 */
const withoutUpgrade = (caddyfile: string) => {
  const broken = caddyfile.replace(upgrade, `${upgrade} {\n\t\theader_up -Upgrade\n\t}`)
  assert.notStrictEqual(broken, caddyfile, `the mutation found the line it removes in ${caddyfile}`)
  return broken
}

/**
 * One case, once the probe found a Caddy: a machine with neither reports skipped with the reason instead of passing
 * quietly, and it does so without booting a server or a proxy.
 */
const withCaddy = <A, E, R>(ctx: { readonly skip: (note?: string) => void }, self: Effect.Effect<A, E, R>): Effect.Effect<A | void, E, R> => {
  if (caddy !== undefined) return self
  ctx.skip(noCaddy)
  return Effect.void
}

// The proxy needs a Caddy this machine has or Nix provides, probed once the suite runs rather than when this file is
// collected; a machine with neither skips each case with the reason, and `fixtures/vps-tls-proxy/README.md` records the
// host and versions a real run used. `verification/README.md` lists this file as the periodic proof of plans/17 D6.
describe('the vps profile behind a disposable TLS reverse proxy', () => {
  // The one `caddy version` here answers from `PATH` immediately; a machine without one pays a `nix build` the first time
  // it runs — minutes on a store that never held Caddy — which is why this probe is not on the module's import path.
  beforeAll(async () => {
    caddy = Option.getOrUndefined(await Effect.runPromise(findCaddy.pipe(Effect.provide(NodeServices.layer), Effect.orDie)))
  }, 600_000)

  // Each case boots a real server (~1 s), starts Caddy (~0.2 s from a prebuilt binary, ~2 s through Nix) and runs two or
  // three client processes; 60 s is that budget with room on a loaded machine.
  const budget = 60_000

  it.layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(it => {
    it.effect(
      'HTTP answers the same over TLS as directly: /health, the owner’s threads.list, and a 401 for a synthetic bearer',
      ctx =>
        withCaddy(
          ctx,
          Effect.gen(function* () {
            const home = yield* scratchHome
            yield* withVps({
              home,
              use: ({ url, wsUrl }) =>
                Effect.gen(function* () {
                  const thread = yield* seedThread(url)
                  const direct = yield* runClient({ target: { http: url, ws: wsUrl } })
                  const proxied = yield* withProxy({
                    caddyfile: fixture,
                    upstream: upstreamOf(url),
                    home: `${home}/proxy`,
                    use: proxy => runClient({ target: { http: proxy.url, ws: proxy.wsUrl }, ca: proxy.ca }),
                  })

                  const overTls = answered(proxied.http, 'the HTTPS calls answered')
                  assert.deepStrictEqual(overTls, answered(direct.http, 'the direct HTTP calls answered'), 'route parity over TLS')
                  assert.deepStrictEqual(overTls.health, { status: 200, body: { status: 'ok' } }, '/health needs no token')
                  assert.strictEqual(overTls.list.status, 200)
                  assert.deepStrictEqual(pageOf(overTls.list.body).threads, [thread], 'the proxy reads the same threads')
                  assert.strictEqual(overTls.invalid.status, 401, 'a bearer nobody minted is refused before any operation runs')
                }),
            })
          }).pipe(Effect.orDie),
        ),
      budget,
    )

    it.effect(
      'the owner’s WebSocket round-trips over TLS: the same participant, the same threads, and a refusal for a bad bearer',
      ctx =>
        withCaddy(
          ctx,
          Effect.gen(function* () {
            const home = yield* scratchHome
            yield* withVps({
              home,
              use: ({ url, wsUrl }) =>
                Effect.gen(function* () {
                  const thread = yield* seedThread(url)
                  const direct = yield* runClient({ target: { http: url, ws: wsUrl } })
                  const proxied = yield* withProxy({
                    caddyfile: fixture,
                    upstream: upstreamOf(url),
                    home: `${home}/proxy`,
                    use: proxy => runClient({ target: { http: proxy.url, ws: proxy.wsUrl }, ca: proxy.ca }),
                  })

                  const streamed = answered(proxied.ws, 'the proxied WebSocket answered')
                  assert.deepStrictEqual(streamed, answered(direct.ws, 'the direct WebSocket answered'), 'the same frames over TLS')
                  assert.deepStrictEqual(streamed.participant, { id: 'alice', kind: 'human' }, 'provenance from the token, not the proxy')
                  assert.deepStrictEqual(pageOf(streamed.list).threads, [thread])
                  assert.strictEqual(proxied.wsInvalid.failed, 'Unauthenticated', 'the handshake is refused after TLS, not skipped')
                  assert.strictEqual(direct.wsInvalid.failed, 'Unauthenticated')
                }),
            })
          }).pipe(Effect.orDie),
        ),
      budget,
    )

    it.effect(
      'a proxy that drops the upgrade keeps every HTTP route and loses the WebSocket: the mutation the proof rests on',
      ctx =>
        withCaddy(
          ctx,
          Effect.gen(function* () {
            const home = yield* scratchHome
            const fs = yield* FileSystem.FileSystem
            const caddyfile = `${home}/Caddyfile.no-upgrade`
            yield* fs.writeFileString(caddyfile, withoutUpgrade(yield* fs.readFileString(fixture)))
            yield* withVps({
              home,
              use: ({ url }) =>
                Effect.gen(function* () {
                  const thread = yield* seedThread(url)
                  const proxied = yield* withProxy({
                    caddyfile,
                    upstream: upstreamOf(url),
                    home: `${home}/proxy`,
                    use: proxy => runClient({ target: { http: proxy.url, ws: proxy.wsUrl }, ca: proxy.ca }),
                  })

                  const overTls = answered(proxied.http, 'the HTTPS calls still answered')
                  assert.deepStrictEqual(overTls.health, { status: 200, body: { status: 'ok' } })
                  assert.deepStrictEqual(pageOf(overTls.list.body).threads, [thread], 'HTTP never needed the upgrade')
                  assert.strictEqual(proxied.ws.failed, 'Disconnected', 'without the upgrade the WebSocket cannot open')
                  assert.isNull(proxied.ws.ok)
                }),
            })
          }).pipe(Effect.orDie),
        ),
      budget,
    )

    it.effect(
      'the client trusts only the CA this run generated: without it nothing reaches the proxy, over HTTP or a WebSocket',
      ctx =>
        withCaddy(
          ctx,
          Effect.gen(function* () {
            const home = yield* scratchHome
            yield* withVps({
              home,
              use: ({ url, wsUrl }) =>
                Effect.gen(function* () {
                  yield* seedThread(url)
                  const untrusted = yield* withProxy({
                    caddyfile: fixture,
                    upstream: upstreamOf(url),
                    home: `${home}/proxy`,
                    use: proxy => runClient({ target: { http: proxy.url, ws: proxy.wsUrl } }),
                  })
                  assert.strictEqual(untrusted.http.failed, 'HttpClientError', 'the CA is what makes the certificate acceptable')
                  assert.strictEqual(untrusted.ws.failed, 'Disconnected', 'the same untrusted CA stops the WebSocket handshake')
                  assert.isNull(untrusted.http.ok)
                  const trusted = yield* runClient({ target: { http: url, ws: wsUrl } })
                  assert.deepStrictEqual(answered(trusted.http, 'the direct runtime answered').health.status, 200, 'the runtime itself needs no CA')
                }),
            })
          }).pipe(Effect.orDie),
        ),
      budget,
    )
  })
})
