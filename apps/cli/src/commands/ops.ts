import { type AnyOperation, makeKernel } from '@maocode/kernel'
import { operationsExplain } from '@maocode/runtime'
import { Effect, Schema, Stream } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { contractsPlugin } from '../registry.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { readInput } from '../stdin.ts'

const operationKinds = ['query', 'mutation', 'stream', 'subscription'] as const
type OperationKind = (typeof operationKinds)[number]

/** The registry without a runtime: contracts only, no SQLite, no provider, no tools. That is why `ops` is the startup benchmark. */
const registry = Effect.scoped(
  Effect.gen(function* () {
    const kernel = yield* makeKernel([contractsPlugin])
    const operations = yield* kernel.operations
    return [...operations].sort((left, right) => left.id.localeCompare(right.id))
  }),
)

/** Every registered operation id, for completion and nearest-match hints. */
const operationIds = Effect.map(registry, operations => operations.map(operation => operation.id))

export interface OpsListOptions {
  readonly kind: OperationKind | undefined
}

const list = (options: OpsListOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    const operations = yield* registry
    const listed = operations
      .filter(operation => options.kind === undefined || operation.kind === options.kind)
      .map(operation => ({ id: operation.id, kind: operation.kind, description: operation.description ?? '' }))
    yield* render(
      listed,
      Effect.forEach(listed, operation => out.line(`${operation.id}\t${operation.kind}\t${operation.description}`), { discard: true }),
    )
  })

/** Edit distance, the typo's own measure: `threads.lst` is one edit from `threads.list`. */
const editDistance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const current = [row]
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      current.push(Math.min((previous[column] ?? 0) + 1, (current[column - 1] ?? 0) + 1, (previous[column - 1] ?? 0) + cost))
    }
    previous = current
  }
  return previous[right.length] ?? left.length
}

/**
 * Closest ids first, so an unknown id says what was probably meant: at most three edits, then the typo's own group.
 * One helper for `ops run`, `ops describe` and `mao tool` (BB's nearest-command hint).
 */
export const closestIds = (wanted: string, ids: ReadonlyArray<string>, limit = 3): ReadonlyArray<string> => {
  const near = ids
    .map(id => ({ id, distance: editDistance(wanted, id) }))
    .filter(candidate => candidate.distance <= 3)
    .sort((left, right) => left.distance - right.distance || left.id.localeCompare(right.id))
    .slice(0, limit)
    .map(candidate => candidate.id)
  if (near.length > 0) return near
  const [group] = wanted.split('.')
  const sameGroup = ids.filter(id => id.startsWith(`${group}.`))
  const containing = ids.filter(id => id.includes(wanted) || wanted.includes(id))
  return [...new Set([...sameGroup, ...containing])].slice(0, limit)
}

const findOperation = (id: string) =>
  Effect.gen(function* () {
    const operations = yield* registry
    const found = operations.find(operation => operation.id === id)
    if (found !== undefined) return found
    const close = closestIds(
      id,
      operations.map(operation => operation.id),
    )
    return yield* cliErrors.failure(
      `no operation named ${id}`,
      close.length === 0
        ? 'Run `mao ops list` to see every operation.'
        : `Did you mean ${close.map(id => `\`${id}\``).join(', ')}? \`mao ops list\` shows every operation.`,
      'not_found',
    )
  })

/** A JSON Schema 2020-12 document for one codec, with its shared definitions under `$defs`. */
const jsonSchemaOf = (codec: Schema.Top) => {
  const document = Schema.toJsonSchemaDocument(codec)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema, ...definitions }
}

/** What `ops describe` prints: the contract as data, the same shape for every operation. */
const describeOperation = (operation: AnyOperation) => ({
  id: operation.id,
  kind: operation.kind,
  version: operation.version ?? null,
  description: operation.description ?? '',
  streaming: operation.kind === 'stream' || operation.kind === 'subscription',
  resumable: operation.resume !== undefined,
  input: jsonSchemaOf(operation.input),
  output: jsonSchemaOf(operation.output),
  error: operation.error === undefined ? null : jsonSchemaOf(operation.error),
})

const describe = (id: string) =>
  Effect.gen(function* () {
    const out = yield* Output
    const described = describeOperation(yield* findOperation(id))
    yield* render(
      described,
      Effect.gen(function* () {
        yield* out.line(`${described.id}\t${described.kind}${described.version === null ? '' : `\tv${described.version}`}`)
        yield* out.line(described.description)
        yield* out.line('')
        yield* out.line(`input:  ${JSON.stringify(described.input)}`)
        yield* out.line(`output: ${JSON.stringify(described.output)}`)
        if (described.error !== null) yield* out.line(`error:  ${JSON.stringify(described.error)}`)
        yield* out.line('')
        yield* out.line(`--json prints this as one document; \`mao ops run ${described.id} '<json>'\` calls it.`)
      }),
    )
  })

export interface OpsCallOptions {
  readonly operation: string
  /** JSON text, or `-` for stdin. */
  readonly input: string
}

/** The kernel decodes with the operation's input schema and encodes with its output schema; the CLI only parses JSON. */
const JsonPayload = Schema.fromJsonString(Schema.Json)

const parseInput = (options: OpsCallOptions) =>
  Effect.gen(function* () {
    const text = yield* readInput(options.input)
    return yield* Schema.decodeUnknownEffect(JsonPayload)(text.trim().length === 0 ? '{}' : text).pipe(
      Effect.mapError(error =>
        cliErrors.failure(
          `the input for ${options.operation} is not JSON: ${error.message}`,
          'Pass one JSON argument, e.g. \'{"title":"hello"}\', or `-` to read it from stdin.',
          'invalid_value',
        ),
      ),
    )
  })

/** The kernel says `UnknownOperation` when the id names nothing; a typo deserves the ids it probably meant. */
// The plain sentence no longer carries the tag, so the cause is read from `detail`, where the renderer keeps it.
const unknownOperation = (error: CliFailure) => error.code === 'not_found' && (error.detail ?? '').includes('UnknownOperation')

const suggestOperation = (wanted: string, error: CliFailure) =>
  Effect.gen(function* () {
    const close = closestIds(wanted, yield* operationIds)
    if (close.length === 0) return yield* Effect.fail(error)
    return yield* Effect.fail(
      cliErrors.failure(error.message, `Did you mean ${close.map(id => `\`${id}\``).join(', ')}? ${error.hint}`, error.code, error.detail),
    )
  })

/**
 * `mao ops run`: one encoded call, printed as JSON (the output is already the operation's encoded result). The operation
 * is named at runtime, so it goes by id: on `--remote` the server decodes the same JSON with the same schema and answers
 * the same document.
 */
const run = (options: OpsCallOptions & { readonly target: RemoteTarget }) =>
  withCaller(options.target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = yield* parseInput(options)
      const output = yield* caller
        .invokeEncoded(options.operation, input)
        .pipe(Effect.catchIf(unknownOperation, error => suggestOperation(options.operation, error)))
      yield* out.line(yield* formats.prettyJson(output))
    }),
  )

/** `mao ops watch`: every encoded element of a streaming operation, one compact JSON document per line. */
const watch = (options: OpsCallOptions & { readonly target: RemoteTarget }) =>
  withCaller(options.target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = yield* parseInput(options)
      yield* caller
        .streamEncoded(options.operation, input)
        .pipe(Stream.runForEach(element => Effect.flatMap(formats.compactJson(element), text => out.line(text))))
    }),
  )

/** `mao ops explain`: the plan for this caller in the live generation, so it boots the profile the operation lives in. */
const explain = (options: OpsCallOptions & { readonly target: RemoteTarget }) =>
  withCaller(options.target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = yield* parseInput(options)
      const plan = yield* caller
        .invoke(operationsExplain, { operation: options.operation, ...(options.input === '{}' ? {} : { input }) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        plan,
        Effect.gen(function* () {
          yield* out.line(`${plan.operationId}\tgeneration ${plan.generation}\tplan ${plan.planHash}${plan.direct ? '\tdirect' : ''}`)
          yield* out.line(`impl    ${plan.impl.winner}${plan.impl.previous === undefined ? '' : ` (previous: ${plan.impl.previous})`}`)
          for (const shadowed of plan.impl.shadowed) yield* out.line(`shadow  ${shadowed.contribution}: ${shadowed.lostBecause}`)
          for (const step of plan.steps)
            yield* out.line(
              `${step.phase.padEnd(8)}${step.contribution} [${step.plugin}, ${step.scope}${step.band === undefined ? '' : `, ${step.band}`}] ${step.placedBy.join('; ')}`,
            )
          for (const skipped of plan.skipped) yield* out.line(`skipped ${skipped.contribution}: ${skipped.why}`)
        }),
      )
    }),
  )

/** The `mao ops` commands, plus the registry lookups completion uses. */
export const ops = { list, describe, run, watch, explain, operationIds }
