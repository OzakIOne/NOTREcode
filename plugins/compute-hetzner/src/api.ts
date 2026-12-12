import { ComputeFailure, ComputeNotConfigured } from '@maocode/compute/contracts'
import { Duration, Effect, type Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'

/** The fields of a Hetzner server this adapter reads. */
const Server = Schema.Struct({ id: Schema.Number, name: Schema.String, status: Schema.String })
type Server = typeof Server.Type

const ServerBody = Schema.Struct({ server: Server })
const ServersBody = Schema.Struct({ servers: Schema.Array(Server) })
const ErrorBody = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) })
const decodeError = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody))

/** The label every server this adapter creates carries: destroy and resumed provisioning find servers by it. */
export const machineLabel = 'maocode-machine'

/** What to do about each Hetzner error code (https://docs.hetzner.cloud/reference/cloud#errors). */
const hintFor = (code: string, tokenRef: string) => {
  switch (code) {
    case 'unauthorized':
    case 'forbidden':
      return `Hetzner refused the token: check that ${tokenRef} resolves to a Read & Write API token of the project (export NOTRECODE_SECRET_${tokenRef.slice('secret:'.length)}), then retry.`
    case 'invalid_input':
      return 'Check fleet.compute.hetzner serverType, location and image (and the spec region/image) against `hcloud server-type list`, `hcloud location list` and `hcloud image list`.'
    case 'resource_limit_exceeded':
      return 'The project hit its server limit: release machines (`mao compute list`), or ask Hetzner for a higher limit.'
    case 'resource_unavailable':
    case 'placement_error':
      return 'The server type is sold out in that location: pick another location (spec region) or serverType.'
    case 'uniqueness_error':
      return 'A server with this name exists in the project: release the machine with that id, or delete the server in the Hetzner console.'
    case 'rate_limit_exceeded':
      return 'Hetzner rate limit reached (3600 requests/hour): retry in a few minutes.'
    default:
      return 'Retry; if it persists, check https://status.hetzner.com and the server in the Hetzner console.'
  }
}

/**
 * A small Hetzner Cloud API client: the four calls the adapter needs, each one span, the token sent only as the
 * bearer header. Every failure is a `ComputeFailure` (or `ComputeNotConfigured` for a refused token) with a hint.
 */
export const makeHetznerApi = (input: {
  readonly http: HttpClient.HttpClient
  readonly baseUrl: string
  readonly tokenRef: string
  readonly token: Effect.Effect<Redacted.Redacted<string>, ComputeNotConfigured>
}) => {
  const call = <A>(
    what: string,
    build: (token: Redacted.Redacted<string>) => HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, unknown>,
    /** What a 404 answers instead of failing (a delete of a server that is already gone). */
    whenMissing?: A,
  ) =>
    Effect.gen(function* () {
      const token = yield* input.token
      const response = yield* input.http.execute(build(token).pipe(HttpClientRequest.acceptJson)).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(30),
          orElse: () =>
            Effect.fail(
              new ComputeFailure({ message: `hetzner ${what}: no answer in 30 s`, hint: 'Check the network and https://status.hetzner.com, then retry.' }),
            ),
        }),
        Effect.mapError(error =>
          error instanceof ComputeFailure
            ? error
            : new ComputeFailure({ message: `hetzner ${what}: ${error.message}`, hint: 'Check the network (and apiUrl), then retry.' }),
        ),
      )
      if (response.status === 404 && whenMissing !== undefined) return whenMissing
      if (response.status >= 400) {
        const text = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
        const body = decodeError(text)
        const code = body._tag === 'Some' ? body.value.error.code : `http_${response.status}`
        const message = body._tag === 'Some' ? body.value.error.message : `HTTP ${response.status}`
        const failure = { message: `hetzner ${what}: ${code}: ${message}`, hint: hintFor(code, input.tokenRef) }
        if (code === 'unauthorized') return yield* new ComputeNotConfigured({ provider: 'hetzner', ...failure })
        return yield* new ComputeFailure(failure)
      }
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(
          () =>
            new ComputeFailure({
              message: `hetzner ${what}: unexpected response shape`,
              hint: 'The Hetzner API changed or apiUrl points elsewhere: check apiUrl, and report it.',
            }),
        ),
      )
    }).pipe(Effect.withSpan('hetzner api call', { attributes: { what } }))

  const url = (path: string) => `${input.baseUrl.replace(/\/$/, '')}${path}`
  const authorized = (request: HttpClientRequest.HttpClientRequest, token: Redacted.Redacted<string>) => HttpClientRequest.bearerToken(request, token)

  return {
    /** Servers carrying `maocode-machine=<machineId>`: at most one in practice. */
    findByMachine: (machineId: string) =>
      Effect.map(
        call(
          'list servers',
          token => authorized(HttpClientRequest.get(url('/servers'), { urlParams: { label_selector: `${machineLabel}==${machineId}` } }), token),
          ServersBody,
        ),
        body => body.servers,
      ),
    create: (server: {
      readonly name: string
      readonly serverType: string
      readonly location: string
      readonly image: string
      readonly userData: string
      readonly labels: Readonly<Record<string, string>>
      readonly sshKeys: ReadonlyArray<string>
    }) =>
      Effect.map(
        call(
          'create server',
          token =>
            authorized(HttpClientRequest.post(url('/servers')), token).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                name: server.name,
                server_type: server.serverType,
                location: server.location,
                image: server.image,
                user_data: server.userData,
                labels: server.labels,
                ssh_keys: server.sshKeys,
                start_after_create: true,
                public_net: { enable_ipv4: true, enable_ipv6: true },
              }),
            ),
          ServerBody,
        ),
        body => body.server,
      ),
    get: (id: number) =>
      Effect.map(
        call('get server', token => authorized(HttpClientRequest.get(url(`/servers/${id}`)), token), ServerBody),
        body => body.server,
      ),
    /** Deletes a server; one that is already gone (404) counts as deleted. */
    remove: (id: number) =>
      Effect.asVoid(call('delete server', token => authorized(HttpClientRequest.make('DELETE')(url(`/servers/${id}`)), token), Schema.Unknown, 'gone')),
  }
}
