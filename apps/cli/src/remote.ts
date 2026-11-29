import { type AnyOperation, type OperationDef, type StreamKind, type UnaryKind, WireError } from '@maocode/kernel'
import { Runtime, Secrets } from '@maocode/runtime'
import type { Connection } from '@maocode/sdk/client'
import { ClientInfo } from '@maocode/transport'
import { Config, Effect, Option, Redacted, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Socket } from 'effect/socket'
import { cliErrors, type CliFailure } from './errors.ts'
import { serversOf } from './servers-config.ts'
import { version } from './version.ts'

/** Where a local CLI command reaches the installation's running `mao serve`, and the token it authenticates with. */
export interface ServerTarget {
  readonly url: string
  readonly token: string
  /**
   * What this command tells the server it is, sent with every call and every stream. Self-reported and untrusted: it
   * labels the session in the server's client list, it grants nothing.
   */
  readonly client: ClientInfo
}

const localHost = (host: string) => (host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host)

const decodeWireError = Schema.decodeUnknownOption(WireError)

/** The `x-maocode-client` header: the same struct as `Hello.client`, encoded as JSON. */
const encodeClient = Schema.encodeSync(Schema.fromJsonString(ClientInfo))

/** The first of these environment variables that is set: a login shell exports `USER` or `USERNAME`, not both. */
const firstSet = (names: ReadonlyArray<string>) =>
  Effect.forEach(names, name => Config.option(Config.String(name)).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))).pipe(
    Effect.map(Option.firstSomeOf),
  )

/**
 * The machine's name as the shell prints it: `uname -n`, since a hostname is what labels a session for its owner and
 * `node:os` is not importable here. Spawned only for a remote call, and omitted when there is no `uname` or it stays
 * silent past a second: a command that cannot name its machine still reaches the server.
 */
const machineName = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(ChildProcess.make('uname', ['-n'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' }))
    const first = yield* child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead, Effect.timeoutOption('1 second'))
    return Option.flatMap(Option.flatten(first), line => (line.trim() === '' ? Option.none<string>() : Option.some(line.trim())))
  }),
).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))

/** What this CLI tells a server it is: its kind, its name, its version, and who and where it runs when the machine says. */
const clientIdentity = Effect.gen(function* () {
  const user = yield* firstSet(['USER', 'USERNAME'])
  const platform = yield* Config.option(Config.String('OSTYPE')).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))
  const host = yield* machineName
  let identity: ClientInfo = { kind: 'cli', name: 'mao', version }
  if (Option.isSome(user)) identity = { ...identity, user: user.value }
  if (Option.isSome(host)) identity = { ...identity, host: host.value }
  if (Option.isSome(platform)) identity = { ...identity, platform: platform.value }
  return identity
})

/**
 * One server the CLI reaches: `--remote-url` when given (a `mao serve --port 0` address), a server `mao servers add`
 * paired (`--server`), else `server.host:server.port` from config. The token is the addressed server's: the first
 * `server.tokens` entry for the installation's own address, the paired entry's secret for a named server, resolved on this
 * machine; it never leaves it.
 */
export const serverTarget = (options: {
  readonly url?: string | undefined
  readonly server?: string | undefined
}): Effect.Effect<ServerTarget, CliFailure, Runtime | Secrets | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const runtime = yield* Runtime
    const config = runtime.config
    if (options.server !== undefined && options.url !== undefined)
      return yield* Effect.fail(
        cliErrors.failure(
          '--server and --remote-url name two different servers',
          'Pass one: `--server <name>` for a server `mao servers add` paired, or `--remote-url <url>` for an address you know.',
          'invalid_value',
        ),
      )
    const secrets = yield* Secrets
    if (options.server !== undefined) {
      const paired = (yield* serversOf(config)).find(entry => entry.name === options.server)
      if (paired === undefined) {
        const names = (yield* serversOf(config)).map(entry => entry.name)
        return yield* Effect.fail(
          cliErrors.failure(
            `no server is named ${options.server}`,
            names.length === 0
              ? 'Pair one first: run `mao web login` on the server, then `mao servers add <name> <url> --code <code>` here.'
              : `Pair it with \`mao servers add ${options.server} <url> --code <code>\`, or use one of: ${names.join(', ')}.`,
            'not_found',
          ),
        )
      }
      const token = yield* secrets.resolve(paired.token)
      return { url: paired.url.replace(/\/$/, ''), token: Redacted.value(token), client: yield* clientIdentity }
    }
    const first = config.server.tokens[0]
    if (first === undefined)
      return yield* Effect.fail(
        cliErrors.failure(
          'this installation has no server token, so a local command cannot reach its server',
          'Add a token with `mao config edit` (server.tokens) and export the secret it references, or run `mao serve` on a loopback bind: it mints secret:SERVER_OWNER itself. A remote server can be paired with `mao servers add` instead.',
        ),
      )
    const url = options.url ?? `http://${localHost(config.server.host)}:${config.server.port}`
    const token = yield* secrets.resolve(first.token)
    return { url: url.replace(/\/$/, ''), token: Redacted.value(token), client: yield* clientIdentity }
  }).pipe(Effect.mapError(error => (cliErrors.isCliFailure(error) ? error : cliErrors.renderError(error))))

const unreachable = (target: ServerTarget) => (error: { readonly message: string }) =>
  cliErrors.failure(
    `could not reach the installation's server at ${target.url}: ${error.message}`,
    `Start it with \`mao serve\` on that address (config server.host/server.port), or pass --url with the address it printed.`,
    'server_unreachable',
  )

/** The input as the transport sends it: canonical JSON, whatever the operation's input codec encodes to. */
const toJson = (operationId: string, value: unknown): Effect.Effect<Schema.Json, CliFailure> =>
  Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
    Effect.mapError(error =>
      cliErrors.failure(`${operationId} input is not JSON: ${error.message}`, `Check the value against \`mao ops describe ${operationId}\`.`, 'invalid_value'),
    ),
  )

/**
 * `POST /invoke/<id>` on the target's address, keeping its query: a shared daemon scopes its runtime with `?project=`, so
 * the project must survive the path join instead of landing after the operation id.
 */
const invokeAddress = (target: ServerTarget, operationId: string) => {
  const address = new URL(target.url)
  address.pathname = `${address.pathname.replace(/\/+$/u, '')}/invoke/${operationId}`
  return address.toString()
}

/** One `POST /invoke/<id>` with an already-encoded body: a non-200 answer fails with the wire error. */
const post = (target: ServerTarget, operationId: string, input: Schema.Json): Effect.Effect<Schema.Json, WireError | CliFailure> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(invokeAddress(target, operationId)).pipe(
      HttpClientRequest.setHeader('authorization', `Bearer ${target.token}`),
      HttpClientRequest.setHeader('x-maocode-client', encodeClient(target.client)),
      HttpClientRequest.bodyJsonUnsafe(input),
    )
    const response = yield* client.execute(request).pipe(Effect.mapError(unreachable(target)))
    const body = yield* response.json.pipe(Effect.mapError(unreachable(target)))
    if (response.status === 200) return body
    const wire = decodeWireError(body)
    if (Option.isSome(wire)) return yield* Effect.fail(wire.value)
    return yield* Effect.fail(
      cliErrors.failure(
        `${operationId} failed with HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}`,
        'The server and this command must run the same version; restart `mao serve` and retry.',
      ),
    )
  }).pipe(Effect.provide(FetchHttpClient.layer))

/** The operation's input encoded to JSON (its Schema validates it, naming the field and the fix), then its output decoded. */
const exchange = <I, O, E>(target: ServerTarget, operation: OperationDef<I, O, E, UnaryKind>, input: I): Effect.Effect<O, WireError | CliFailure> =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(
    Effect.mapError(error =>
      cliErrors.failure(
        `${operation.id} input is not valid: ${error.message}`,
        `Check the value against \`mao ops describe ${operation.id}\`.`,
        'invalid_value',
      ),
    ),
    Effect.flatMap(body => toJson(operation.id, body)),
    Effect.flatMap(body => post(target, operation.id, body)),
    Effect.flatMap(body =>
      Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(body).pipe(
        Effect.mapError(error =>
          cliErrors.failure(
            `${operation.id} answered a value this CLI cannot decode: ${error.message}`,
            'The server and this command must run the same version; restart `mao serve` and retry.',
          ),
        ),
      ),
    ),
  )

/**
 * The installation's HTTP surface, grouped so this module keeps two callable exports (`serverTarget`, `invokeServer`).
 * `wire` and `rendered` take the operation contract, so the input Schema validates a typed value before it crosses.
 */
export class ServerCalls {
  /** One call with wire failures kept: a command that reads the operation's own error needs it. */
  static readonly wire = exchange

  /** `wire` with the failure rendered the way a command prints it. */
  static readonly rendered = <I, O, E>(target: ServerTarget, operation: OperationDef<I, O, E, UnaryKind>, input: I): Effect.Effect<O, CliFailure> =>
    exchange(target, operation, input).pipe(Effect.mapError(renderedFailure))

  /** One stream over the server's WebSocket transport, its elements decoded with the operation's Schema. */
  static readonly stream = <I, O, E>(target: ServerTarget, operation: OperationDef<I, O, E, StreamKind>, input: I): Stream.Stream<O, CliFailure> =>
    overSocket(target, connection => connection.stream(operation, input))

  /** A stream by operation id with a JSON input, answering encoded elements (`ops watch`), like `invokeServer` for a call. */
  static readonly streamEncoded = (target: ServerTarget, operationId: string, input: Schema.Json): Stream.Stream<unknown, CliFailure> =>
    overSocket(target, connection => connection.streamEncoded(operationId, input))

  /** `http(s)://` is the address `mao serve` prints; its WebSocket listens on the same one as `ws(s)://`. */
  static readonly webSocketUrl = (url: string) => url.replace(/^http(s?):\/\//u, 'ws$1://')
}

/**
 * Opens the server's WebSocket transport (the one `mao tui --url` drives) for one stream. The socket lives exactly as long
 * as the stream: it closes when the stream ends, fails or is interrupted (Ctrl-C), and closing it cancels the stream on
 * the server. The SDK client is imported here, so a local command never loads it.
 */
const overSocket = <A>(target: ServerTarget, open: (connection: Connection) => Stream.Stream<A, unknown>): Stream.Stream<A, CliFailure> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const sdk = yield* Effect.promise(() => import('@maocode/sdk/client'))
      const connection = yield* sdk
        .remoteConnection(ServerCalls.webSocketUrl(target.url), { token: target.token, client: target.client })
        .pipe(Effect.mapError(error => (error._tag === 'Disconnected' ? unreachable(target)(error) : cliErrors.renderError(error))))
      return open(connection)
    }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal)),
  ).pipe(Stream.mapError(cliErrors.renderError))

/** The failure a command prints: a wire error rendered the way the command's own wording would, or the CLI failure as is. */
const renderedFailure = (error: WireError | CliFailure): CliFailure => (Schema.is(WireError)(error) ? cliErrors.renderError(error) : error)

/**
 * One unary call over the transport's HTTP surface, with a failure rendered the way a command prints it: a command
 * names what failed, not the operation it called (`ThreadNotFound (thread nope)`), and the local call paths render the
 * same way, so one command reads the same whether it ran here or on the server.
 */
export const invokeServer = <O>(
  target: ServerTarget,
  operation: Pick<AnyOperation, 'id'> & { readonly output: Schema.Codec<O, unknown> },
  input: unknown,
  /**
   * How a wire failure renders. Every command now reads the same plain sentence, so a caller only overrides it when it
   * owns the wording (`ops run` and `mao tool` name the operation they were told to call).
   */
  options: { readonly renderError?: (error: WireError) => CliFailure } = {},
): Effect.Effect<O, CliFailure> =>
  toJson(operation.id, input).pipe(
    Effect.flatMap(body => post(target, operation.id, body)),
    Effect.flatMap(body =>
      Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(body).pipe(
        Effect.mapError(error =>
          cliErrors.failure(
            `${operation.id} answered a value this CLI cannot decode: ${error.message}`,
            'The server and this command must run the same version; restart `mao serve` and retry.',
          ),
        ),
      ),
    ),
    Effect.mapError(error => (Schema.is(WireError)(error) ? (options.renderError ?? cliErrors.renderError)(error) : error)),
  )
