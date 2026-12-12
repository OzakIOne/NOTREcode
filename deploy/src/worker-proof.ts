import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, Redacted, Schema, Stdio } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'

/**
 * The edge smoke for a Cloudflare deployment: does it answer authenticated writes that come back out of the Durable
 * Object's own SQLite database, and does it keep two installations apart? `deploy/test/worker-proof.system.test.ts`
 * proves it against the real `ThreadsObject` in local workerd; this module is what a deployment check runs.
 *
 * Three rules shape it. It writes to exactly two dedicated installations, never a user's, because
 * `x-maocode-installation` picks the Durable Object and therefore the SQLite database. It creates the one
 * `cloudflare-proof` marker only in an explicit `--seed` run, so the periodic on-call check reads and never writes. And a
 * rejected expectation is reported as a phase, a status and a count: no request body, no response body and neither the
 * token nor the deliberately wrong bearer ever leave the process.
 */

/** The two installation names this proof uses, and nothing else: each one its own Durable Object and SQLite database. */
const installations = { primary: 'proof-primary', isolation: 'proof-isolation' } as const

/** The one thread this proof owns: a fixed project and title, so a periodic run finds it instead of creating a second. */
const marker = { project: 'cloudflare-proof', title: 'cloudflare-proof' } as const

/** A bearer no deployment answers, so an empty or permissive secret binding is caught rather than passed. */
const unknownToken = 'worker-proof-unknown-token'

/** One request's budget. A smoke that hangs is a failed smoke; the whole run is a handful of requests. */
const requestBudget = '5 seconds'

const installationHeader = 'x-maocode-installation'

const phases = ['setup', 'health', 'auth', 'probe', 'seed', 'marker', 'isolation'] as const
type Phase = (typeof phases)[number]

/** One line of the report: a phase, whether it held and, where it counts something, how many. */
const ProofCheck = Schema.Struct({
  phase: Schema.Literals(phases),
  status: Schema.Literals(['passed', 'failed']),
  count: Schema.optionalKey(Schema.Int),
})
type ProofCheck = typeof ProofCheck.Type

/** What a run reports: every phase that ran, the marker's opaque id, and whether all of them held. */
const WorkerProofReport = Schema.Struct({
  checks: Schema.Array(ProofCheck),
  ok: Schema.Boolean,
  thread: Schema.NullOr(Schema.String),
})
type WorkerProofReport = typeof WorkerProofReport.Type

/**
 * A run that stopped: the phase that did not hold, what it expected and observed in this module's own words, and the one
 * thing to do about it. `checks` is everything that ran before it, so health-only green is visible in the failure, and
 * `message` is the one line a process exit prints.
 */
export class WorkerProofFailed extends Schema.TaggedError<WorkerProofFailed>()('WorkerProofFailed', {
  phase: Schema.Literals(phases),
  observed: Schema.String,
  hint: Schema.String,
  message: Schema.String,
  checks: Schema.Array(ProofCheck),
}) {}

/** The failure for one phase: `message` is built here so no call site forgets that an exit prints only the message. */
const failure = (options: { readonly phase: Phase; readonly observed: string; readonly hint: string; readonly checks: ReadonlyArray<ProofCheck> }) =>
  new WorkerProofFailed({ ...options, message: `${options.observed}. ${options.hint}` })

/** One expectation that did not hold, before the phase that owns it turns it into a report. */
class Unmet extends Schema.TaggedError<Unmet>()('Unmet', {
  observed: Schema.String,
  hint: Schema.String,
}) {}

/** Only the fields a check reads are decoded: nothing else from a response body is kept or printed. */
const Health = Schema.Struct({ status: Schema.Literal('ok') })
const MarkerThread = Schema.Struct({ id: Schema.String, title: Schema.String, project: Schema.NullOr(Schema.String) })
const MarkerPage = Schema.Struct({ threads: Schema.Array(MarkerThread) })
const WireRefusal = Schema.Struct({
  _tag: Schema.Literal('OperationFailed'),
  operationId: Schema.String,
  error: Schema.Struct({ _tag: Schema.String }),
})

interface WorkerProofOptions {
  /** The deployment origin. Plain `http:` is accepted only for a literal loopback origin (a local proof). */
  readonly origin: string
  /** `NOTRECODE_TOKEN`, read from the environment by the entry point: it never travels in argv and never prints. */
  readonly token: Redacted.Redacted<string>
  /** `--seed`: the owner run allowed to create the marker. A periodic run leaves it off and only reads. */
  readonly seed?: boolean | undefined
  /** The marker id a `--seed` run printed; a run without `--seed` requires it. */
  readonly thread?: string | undefined
}

const loopbackHosts: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/**
 * The origin a run may reach: `https:`, or `http:` only when the host is a literal loopback address, which is what a
 * local workerd proof uses. The path is refused rather than silently dropped, so an origin pasted with `/invoke` in it
 * fails here instead of half-working later.
 */
export const proofOrigin = (value: string) =>
  Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => new URL(value),
      catch: () =>
        failure({
          phase: 'setup',
          observed: '--origin is not a URL',
          hint: 'pass the deployment origin, for example --origin https://maocode-threads.<account>.workers.dev',
          checks: [],
        }),
    })
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '')
      return yield* failure({
        phase: 'setup',
        observed: '--origin carries a path, a query or a fragment',
        hint: 'pass the origin only: this proof appends /health, /probe and /invoke/<operation id> itself',
        checks: [],
      })
    if (url.protocol === 'https:') return url
    if (url.protocol === 'http:' && loopbackHosts.has(url.hostname)) return url
    return yield* failure({
      phase: 'setup',
      observed: `${url.protocol} is refused for this origin`,
      hint: 'use an https origin for a deployment; plain http is only for a literal loopback origin (localhost or 127.0.0.1) in a local proof',
      checks: [],
    })
  })

/** One bounded request: a timeout, and no redirect followed, so a moved or proxied worker is reported instead of chased. */
const send = Effect.fn('worker proof request')(function* (request: HttpClientRequest.HttpClientRequest) {
  const http = yield* HttpClient.HttpClient
  return yield* http.execute(request).pipe(
    Effect.timeout(requestBudget),
    Effect.mapError(
      () =>
        new Unmet({
          observed: 'the request did not answer inside its budget, or the origin refused the connection',
          hint: 'check that the deployment answers GET /health from this machine and that --origin is its origin',
        }),
    ),
  )
})

/** The response body, read inside its own budget: a stalled body is a failed check, not a hanging run. */
const read = Effect.fn('worker proof body')(function* (response: HttpClientResponse.HttpClientResponse) {
  return yield* response.text.pipe(
    Effect.timeout(requestBudget),
    Effect.mapError(
      () =>
        new Unmet({
          observed: 'the response body did not arrive inside its budget',
          hint: 'the deployment answers too slowly for a proof; fix its health before running this again',
        }),
    ),
  )
})

const invoke = (options: {
  readonly origin: string
  readonly operation: string
  readonly input: Schema.Json
  readonly installation: string
  readonly token?: Redacted.Redacted<string> | undefined
}) => {
  const request = HttpClientRequest.post(new URL(`/invoke/${options.operation}`, options.origin)).pipe(
    HttpClientRequest.setHeaders({ 'content-type': 'application/json', [installationHeader]: options.installation }),
    HttpClientRequest.bodyText(JSON.stringify(options.input), 'application/json'),
  )
  if (options.token === undefined) return request
  return HttpClientRequest.setHeader(request, 'authorization', `Bearer ${Redacted.value(options.token)}`)
}

const decodeJson = <A>(schema: Schema.Codec<A, unknown, never, never>, text: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)

/**
 * Runs the smoke. `--seed` finds or creates the one marker and returns its opaque id; every other run requires that id,
 * reads the marker back by id and title under `proof-primary`, and proves `proof-isolation` cannot read it.
 */
export const runWorkerProof = (options: WorkerProofOptions) =>
  Effect.gen(function* () {
    const origin = yield* proofOrigin(options.origin)
    const base = origin.origin
    // The report is built here and travels on the failure too, so a caller sees which phases held before the one that did
    // not. Everything in it is this module's own words plus a status code, a count and the marker id.
    const checks: Array<ProofCheck> = []
    const passed = (phase: Phase, count?: number) => {
      checks.push(count === undefined ? { phase, status: 'passed' } : { phase, status: 'passed', count })
    }
    const failed = (phase: Phase, observed: string, hint: string) => failure({ phase, observed, hint, checks: [...checks, { phase, status: 'failed' }] })
    const guarded = <A, R>(phase: Phase, effect: Effect.Effect<A, Unmet, R>): Effect.Effect<A, WorkerProofFailed, R> =>
      effect.pipe(Effect.catchTag('Unmet', (unmet: Unmet) => Effect.fail(failed(phase, unmet.observed, unmet.hint))))

    const call = (request: {
      readonly installation: string
      readonly operation: string
      readonly input: Schema.Json
      readonly token?: Redacted.Redacted<string> | undefined
    }) => send(invoke({ origin: base, ...request }))

    /** The installation's own marker threads, by the fixed project and title: what "the marker exists" means. */
    const listMarkers = (installation: string) =>
      Effect.gen(function* () {
        const response = yield* call({ installation, operation: 'threads.list', input: { project: marker.project }, token: options.token })
        if (response.status !== 200)
          return yield* new Unmet({
            observed: `threads.list answered ${response.status}`,
            hint: 'the profile serves threads.list; a 401 means NOTRECODE_TOKEN is not this deployment secret',
          })
        const page = yield* decodeJson(MarkerPage, yield* read(response)).pipe(
          Effect.mapError(
            () =>
              new Unmet({
                observed: 'threads.list did not answer a page of threads',
                hint: 'point --origin at a maocode Worker: this app serves threads.list over POST /invoke',
              }),
          ),
        )
        return page.threads.filter(thread => thread.project === marker.project && thread.title === marker.title)
      })

    /** Reads one thread back and checks it is the marker, so an id alone cannot pass. */
    const readMarker = (installation: string, id: string) =>
      Effect.gen(function* () {
        const response = yield* call({ installation, operation: 'threads.get', input: { thread: id }, token: options.token })
        if (response.status !== 200)
          return yield* new Unmet({
            observed: `threads.get on the marker answered ${response.status}`,
            hint: 'the seeded marker must be readable by id: re-run with --seed to find or restore it',
          })
        const thread = yield* decodeJson(MarkerThread, yield* read(response)).pipe(
          Effect.mapError(
            () =>
              new Unmet({
                observed: 'threads.get did not answer a thread',
                hint: 'point --origin at a maocode Worker: this app serves threads.get over POST /invoke',
              }),
          ),
        )
        if (thread.id !== id || thread.title !== marker.title || thread.project !== marker.project)
          return yield* new Unmet({
            observed: 'threads.get answered a thread that is not the cloudflare-proof marker',
            hint: `the marker is the thread titled ${marker.title} in project ${marker.project}; re-run with --seed to recreate it`,
          })
      })

    // A periodic run reads and never writes, so it has nothing to check without the id the owner's seed printed.
    if (options.seed !== true && options.thread === undefined)
      return yield* failed(
        'setup',
        'no marker id was given',
        'run once with --seed: the owner run finds or creates the single cloudflare-proof marker and prints its id. Every periodic run passes that id back with --thread <id> and never writes',
      )

    yield* guarded(
      'health',
      Effect.gen(function* () {
        const response = yield* send(HttpClientRequest.get(new URL('/health', base)))
        if (response.status !== 200)
          return yield* new Unmet({
            observed: `GET /health answered ${response.status}`,
            hint: 'the Worker answers GET /health with {"status":"ok"}; check the route and that the deployment is up',
          })
        yield* decodeJson(Health, yield* read(response)).pipe(
          Effect.mapError(
            () =>
              new Unmet({
                observed: 'GET /health did not answer {"status":"ok"}',
                hint: 'the origin is not this Worker: a proxy page or a placeholder answers 200 too, so point --origin at the deployment itself',
              }),
          ),
        )
      }),
    )
    passed('health')

    yield* guarded(
      'auth',
      Effect.gen(function* () {
        const anonymous = yield* call({
          installation: installations.primary,
          operation: 'threads.create',
          input: { title: marker.title, project: marker.project },
        })
        if (anonymous.status !== 401)
          return yield* new Unmet({
            observed: `POST /invoke/threads.create without a bearer answered ${anonymous.status}`,
            hint: 'every invoke must require Authorization: Bearer $NOTRECODE_TOKEN; an empty secret binding makes the profile accept anything',
          })
        const guessed = yield* call({
          installation: installations.primary,
          operation: 'threads.create',
          input: { title: marker.title, project: marker.project },
          token: Redacted.make(unknownToken),
        })
        if (guessed.status !== 401)
          return yield* new Unmet({
            observed: `POST /invoke/threads.create with an unknown bearer answered ${guessed.status}`,
            hint: 'only the deployment secret may authenticate a write; bind NOTRECODE_TOKEN as a secret, not as a public var',
          })
      }),
    )
    passed('auth')

    yield* guarded(
      'probe',
      Effect.gen(function* () {
        const response = yield* send(HttpClientRequest.get(new URL('/probe', base)))
        if (response.status !== 404)
          return yield* new Unmet({
            observed: `GET /probe answered ${response.status}`,
            hint: 'drop NOTRECODE_PROBE from the deployment: the kernel probe is unauthenticated and names kernel internals',
          })
      }),
    )
    passed('probe')

    let seeded: string | undefined = options.thread
    if (options.seed === true) {
      seeded = yield* guarded(
        'seed',
        Effect.gen(function* () {
          const found = yield* listMarkers(installations.primary)
          if (found.length > 1)
            return yield* new Unmet({
              observed: `threads.list returned ${found.length} cloudflare-proof markers`,
              hint: 'the marker must be unique: archive the extra ones under proof-primary once by hand, then re-run --seed',
            })
          const existing = found.at(0)
          const id =
            existing === undefined
              ? yield* Effect.gen(function* () {
                  const created = yield* call({
                    installation: installations.primary,
                    operation: 'threads.create',
                    input: { title: marker.title, project: marker.project },
                    token: options.token,
                  })
                  if (created.status !== 200)
                    return yield* new Unmet({
                      observed: `threads.create answered ${created.status}`,
                      hint: 'the profile serves threads.create; a 403 means the operation is not exposed on this deployment',
                    })
                  return (yield* decodeJson(MarkerThread, yield* read(created)).pipe(
                    Effect.mapError(
                      () =>
                        new Unmet({
                          observed: 'threads.create did not answer a thread',
                          hint: 'point --origin at a maocode Worker: this app serves threads.create over POST /invoke',
                        }),
                    ),
                  )).id
                })
              : existing.id
          // The round trip: the marker reads back by id, and the list still holds exactly that one. A second seed run must
          // therefore create nothing, which is what keeps a periodic run free of writes and the marker unambiguous. Only
          // this phase ever writes; two owner seeds racing each other leave two markers, which the next run refuses as
          // ambiguous instead of passing on one of them.
          yield* readMarker(installations.primary, id)
          const after = yield* listMarkers(installations.primary)
          if (after.length !== 1 || after.at(0)?.id !== id)
            return yield* new Unmet({
              observed: `threads.list returned ${after.length} cloudflare-proof markers after the seed`,
              hint: 'the Durable Object did not store the marker it answered, so this worker has no SQLite database behind it',
            })
          return id
        }),
      )
      passed('seed', 1)
    }

    // The setup check above refuses a run without `--seed` or `--thread`, and the seed phase sets it otherwise; this
    // keeps the two paths honest for the checks below, which run in closures and cannot see that narrowing.
    const thread = seeded ?? (yield* failed('setup', 'no marker id was given', 'run once with --seed, then pass the id it prints with --thread <id>'))

    yield* guarded(
      'marker',
      Effect.gen(function* () {
        yield* readMarker(installations.primary, thread)
        const listed = yield* listMarkers(installations.primary)
        if (listed.length !== 1)
          return yield* new Unmet({
            observed: `threads.list returned ${listed.length} cloudflare-proof markers`,
            hint: 'the marker must be the only one: re-run with --seed once the extras are archived',
          })
        if (listed.at(0)?.id !== thread)
          return yield* new Unmet({
            observed: 'threads.list returned a marker other than --thread',
            hint: 'pass the id the seed run printed; re-run with --seed to find the current marker',
          })
      }),
    )
    passed('marker', 1)

    yield* guarded(
      'isolation',
      Effect.gen(function* () {
        const response = yield* call({ installation: installations.isolation, operation: 'threads.get', input: { thread }, token: options.token })
        if (response.status === 200)
          return yield* new Unmet({
            observed: 'threads.get answered 200 for the proof-isolation installation',
            hint: 'the two installations share one database: check that the Worker routes x-maocode-installation to its own Durable Object',
          })
        if (response.status !== 422)
          return yield* new Unmet({
            observed: `threads.get answered ${response.status} for the proof-isolation installation`,
            hint: 'an unknown thread is refused by the operation, which the transport answers 422; anything else is a failure of the deployment, not of this proof',
          })
        const refusal = yield* decodeJson(WireRefusal, yield* read(response)).pipe(
          Effect.mapError(
            () =>
              new Unmet({
                observed: 'the refusal under proof-isolation was not a kernel wire error',
                hint: 'the deployment answers invokes with the transport wire errors; anything else means a proxy is answering',
              }),
          ),
        )
        if (refusal.operationId !== 'threads.get' || refusal.error._tag !== 'ThreadNotFound')
          return yield* new Unmet({
            observed: 'the second installation refused the read with something other than an unknown thread',
            hint: 'the marker must simply not exist under proof-isolation: run the periodic proof against a deployment whose installations have separate Durable Objects',
          })
        const listed = yield* listMarkers(installations.isolation)
        if (listed.length !== 0)
          return yield* new Unmet({
            observed: `threads.list under proof-isolation returned ${listed.length} cloudflare-proof markers`,
            hint: 'each installation lists only its own threads; a shared list means every installation reached one Durable Object',
          })
      }),
    )
    passed('isolation', 0)

    return { checks, ok: true, thread } satisfies WorkerProofReport
  }).pipe(
    // A moved worker is reported, never chased: the smoke proves the URL it was given, not a redirect target.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'manual' }),
    Effect.withSpan('worker proof'),
  )

const usage = 'node deploy/src/worker-proof.ts --origin <https://worker> [--seed] [--thread <id>] [--json] (NOTRECODE_TOKEN in the environment)'

/** The value of `--flag value`, or `undefined` when the flag is absent or has no value after it. */
const flagValue = (argv: ReadonlyArray<string>, flag: string) => {
  const index = argv.indexOf(flag)
  return index === -1 ? undefined : argv[index + 1]
}

if (import.meta.main) {
  const main = Effect.gen(function* () {
    const argv = yield* (yield* Stdio.Stdio).args
    const origin = flagValue(argv, '--origin')
    if (origin === undefined) return yield* failure({ phase: 'setup', observed: 'no --origin was given', hint: usage, checks: [] })
    // The token comes from the environment: argv is world-readable, and a secret in it reaches every process list.
    const token = yield* Config.Redacted('NOTRECODE_TOKEN').pipe(
      Effect.mapError(() =>
        failure({
          phase: 'setup',
          observed: 'NOTRECODE_TOKEN is not set in this environment',
          hint: 'export NOTRECODE_TOKEN=<the deployment secret> before running the proof',
          checks: [],
        }),
      ),
    )
    const report = yield* runWorkerProof({ origin, token, seed: argv.includes('--seed'), thread: flagValue(argv, '--thread') })
    if (argv.includes('--json')) return yield* Console.log(JSON.stringify(report))
    for (const check of report.checks) yield* Console.log(`${check.status} ${check.phase}${check.count === undefined ? '' : ` count=${check.count}`}`)
    yield* Console.log(`all checks passed; marker ${report.thread}`)
  })
  main.pipe(Effect.provide(FetchHttpClient.layer), Effect.provide(NodeServices.layer), NodeRuntime.runMain)
}
