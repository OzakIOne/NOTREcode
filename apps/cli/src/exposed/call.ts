import { type KernelShape } from '@maocode/kernel'
import { renderedFromFormatter, RenderFormatterOutput, renderOutput } from '@maocode/mcp/render'
import { Config, Effect, Option, Schema } from 'effect'
import { capabilities } from '../capabilities.ts'
import { confirm } from '../confirm.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import type { ServerTarget } from '../remote.ts'
import type { CliEnvironment, CliRequirements } from '../runtime.ts'
import { CliSettings } from '../settings.ts'
import { readInput } from '../stdin.ts'
import { version } from '../version.ts'
import { narrowedBuiltins, withNarrowedRuntime } from './narrow.ts'
import type { GeneratedCommand } from './plan.ts'
import type { FieldSpec } from '@maocode/mcp/schema-fields'

const InputObject = Schema.Record(Schema.String, Schema.Unknown)
type InputObject = typeof InputObject.Type

const objectOf = (value: unknown): InputObject | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(InputObject)(value))

/** `{a: {b: 1}}` with `['a', 'c']` set to 2 is `{a: {b: 1, c: 2}}`; nothing is mutated. */
const setAt = (target: InputObject, key: ReadonlyArray<string>, value: unknown): InputObject => {
  const [head, ...rest] = key
  if (head === undefined) return target
  return { ...target, [head]: rest.length === 0 ? value : setAt(objectOf(target[head]) ?? {}, rest, value) }
}

const getAt = (target: InputObject, key: ReadonlyArray<string>): unknown => {
  const [head, ...rest] = key
  if (head === undefined) return target
  const value = target[head]
  return rest.length === 0 ? value : getAt(objectOf(value) ?? {}, rest)
}

const parseJson = (options: { readonly text: string; readonly what: string; readonly operationId: string }) =>
  formats
    .parseJsonPayload(options.text)
    .pipe(
      Effect.mapError(error =>
        cliErrors.failure(
          `${options.what} is not JSON: ${error.message}`,
          `Pass JSON (quote it for the shell), or see the schema with \`mao ops describe ${options.operationId}\`.`,
          'invalid_value',
        ),
      ),
    )

/** `--input`: one JSON object (or `-` for stdin) the flags are applied on top of. */
const baseInput = (options: { readonly input: string | undefined; readonly operationId: string }) =>
  Effect.gen(function* () {
    if (options.input === undefined) return {}
    const text = yield* readInput(options.input)
    const parsed = yield* parseJson({ text: text.trim().length === 0 ? '{}' : text, what: '--input', operationId: options.operationId })
    const object = objectOf(parsed)
    if (object === undefined)
      return yield* cliErrors.failure('--input must be a JSON object', `Pass '{"key": "value"}', or use the flags \`--help\` lists.`, 'invalid_value')
    return object
  })

const valueOf = (options: { readonly field: FieldSpec; readonly raw: unknown; readonly operationId: string }) =>
  options.field.type === 'json' && typeof options.raw === 'string'
    ? parseJson({ text: options.raw, what: `--${options.field.flag}`, operationId: options.operationId })
    : Effect.succeed(options.raw)

/**
 * A positional argument arrives as text; an `integer`, `number` or `boolean` field gets the value its JSON Schema
 * expects (`mao pr-steward watch owner/repo 42` sends `number: 42`), so the kernel's decode sees the same input as a flag.
 */
const positionalValue = (options: { readonly field: FieldSpec; readonly text: string; readonly usage: string }) =>
  Effect.gen(function* () {
    const field = options.field
    if (field.type === 'integer' || field.type === 'number') {
      const value = options.text.trim() === '' ? Number.NaN : Number(options.text)
      if (Number.isFinite(value) && (field.type === 'number' || Number.isInteger(value))) return value
      return yield* cliErrors.failure(
        `<${field.flag}> must be ${field.type === 'integer' ? 'a whole number' : 'a number'}, not "${options.text}"`,
        `Pass a ${field.type === 'integer' ? 'whole number' : 'number'}: \`${options.usage} … <${field.flag}>\`; \`${options.usage} --help\` describes it.`,
        'invalid_value',
      )
    }
    if (field.type === 'boolean') {
      if (options.text === 'true' || options.text === 'false') return options.text === 'true'
      return yield* cliErrors.failure(
        `<${field.flag}> must be true or false, not "${options.text}"`,
        `Pass true or false; \`${options.usage} --help\` describes it.`,
        'invalid_value',
      )
    }
    return options.text
  })

/** The input a generated command sends: `--input`, then the flags, then the positional arguments (or their variables). */
export const generatedInput = (options: {
  readonly command: GeneratedCommand
  readonly values: ReadonlyArray<unknown>
  readonly positionals: ReadonlyArray<string | ReadonlyArray<string> | undefined>
  readonly input: string | undefined
}) =>
  Effect.gen(function* () {
    const command = options.command
    const operationId = command.exposed.operation
    const usage = `mao ${command.path.join(' ')}`
    const base = yield* baseInput({ input: options.input, operationId })
    const withFlags = yield* Effect.reduce(
      command.fields.map((field, index) => ({ field, raw: options.values[index] })),
      (): InputObject => base,
      (input, { field, raw }) =>
        raw === undefined ? Effect.succeed(input) : Effect.map(valueOf({ field, raw, operationId }), value => setAt(input, field.key, value)),
    )
    return yield* Effect.reduce(
      command.positionals.map((positional, index) => ({ positional, given: options.positionals[index] })),
      (): InputObject => withFlags,
      (current, { positional, given }) =>
        Effect.gen(function* () {
          const convert = (text: string) => positionalValue({ field: positional.field, text, usage })
          // An argument wins over the flag; the environment fills only what neither set (`MAO_THREAD_ID` in a turn).
          if (given !== undefined)
            return setAt(
              current,
              positional.field.key,
              typeof given === 'string' ? (positional.variadic ? [yield* convert(given)] : yield* convert(given)) : yield* Effect.forEach(given, convert),
            )
          if (positional.env === undefined || getAt(current, positional.field.key) !== undefined) return current
          const fromEnv = yield* Config.option(Config.String(positional.env)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
          return Option.isNone(fromEnv) ? current : setAt(current, positional.field.key, yield* convert(fromEnv.value))
        }),
    )
  })

/** A mutation with a boolean `wait` field the caller left unset: its default depends on who keeps the work alive. */
const waitIsDefaulted = (command: GeneratedCommand, input: InputObject) =>
  !command.exposed.readOnly && input['wait'] === undefined && command.fields.some(field => field.type === 'boolean' && field.key.join('.') === 'wait')

/**
 * A one-shot `mao` exits once the call returns, and work a mutation forked into the process dies with it: `mao backlog
 * start` answered a run id that was never recorded. In-process, such a mutation therefore waits unless the caller passes
 * `--no-wait`. With `--remote` the server keeps the run alive, so the call returns at once (see `watchHint`).
 */
const waitByDefault = (command: GeneratedCommand, input: InputObject, remote: boolean): InputObject =>
  !remote && waitIsDefaulted(command, input) ? { ...input, wait: true } : input

const RunIdOutput = Schema.Struct({ runId: Schema.String })

const decodeRequestList = Schema.decodeUnknownOption(Schema.Struct({ requests: Schema.Array(Schema.Unknown) }))

/** The line a `--remote` call that did not wait prints, so the caller can follow what the server keeps running. */
const watchHint = (output: unknown) =>
  Option.match(Schema.decodeUnknownOption(RunIdOutput)(output), {
    onNone: () => undefined,
    onSome: started => `the server keeps run ${started.runId} going: follow it with \`mao runs watch ${started.runId}\``,
  })

/**
 * How a generated call reaches the kernel: this process's own runtime, the installation's running `mao serve`, or a shared
 * server a thin client is already attached to, which carries its own address and token (a thin client must not boot a
 * runtime to read them).
 */
export type CallTarget = RemoteTarget | { readonly _tag: 'Remote'; readonly url: string; readonly token: string }

/** A `Remote` target either way: the token-less one reads the installation's server or a paired one, the other already names one. */
type RemoteCallTarget = { readonly _tag: 'Remote'; readonly url: string | undefined; readonly server?: string | undefined; readonly token?: string | undefined }

/** The server an explicit target names, built without a runtime: a thin client has none to resolve the installation's. */
const explicitServer = (target: { readonly url: string; readonly token: string }): ServerTarget => ({
  url: target.url.replace(/\/$/u, ''),
  token: target.token,
  client: { kind: 'cli', name: 'mao', version },
})

/**
 * Runs `use` against the installation's running server: only its address and token are read locally (no capability boots).
 * Everything it needs lives in `../remote.ts` and `../runtime.ts`, which are imported here so that a thin client's bundle
 * never contains a project runtime: its own target branch below reads no configuration at all.
 */
const onServer = <A>(
  target: RemoteCallTarget,
  use: (server: ServerTarget) => Effect.Effect<A, CliFailure, CliRequirements>,
): Effect.Effect<A, CliFailure, CliRequirements> =>
  target.token === undefined
    ? Effect.flatMap(
        Effect.promise(() => import('../runtime.ts')),
        runtime =>
          runtime.withCoreRuntime(
            () =>
              Effect.flatMap(
                Effect.promise(() => import('../remote.ts')),
                remote => Effect.flatMap(remote.serverTarget({ url: target.url, server: target.server }), use),
              ),
            { pluginLoad: 'off' },
          ),
      )
    : use(explicitServer({ url: target.url ?? '', token: target.token }))

/**
 * Runs `use` in this process's runtime. Imported on demand for the same reason as `onServer`: the profile and the runtime
 * layer are exactly what a thin client must not load, and a generated command reached from a shared server never runs here.
 * A query run from the bundle boots only the built-ins its plan names (`./narrow.ts`).
 */
const locally = <A>(options: {
  readonly command: GeneratedCommand
  readonly use: (kernel: KernelShape) => Effect.Effect<A, CliFailure, CliEnvironment>
}): Effect.Effect<A, CliFailure, CliRequirements> =>
  Effect.gen(function* () {
    const wanted = options.command.exposed.cli?.capabilities
    const selected = wanted === undefined ? undefined : capabilities.filter(known => wanted.includes(known))
    const runtimeOptions = selected === undefined ? {} : { capabilities: selected, readOnly: options.command.exposed.kind === 'query' }
    const only = narrowedBuiltins({ exposed: options.command.exposed, bundled: globalThis.MAO_BUILD_ID !== undefined })
    if (Option.isSome(only)) return yield* withNarrowedRuntime({ only: only.value, runtime: runtimeOptions, use: options.use })
    const runtime = yield* Effect.promise(() => import('../runtime.ts'))
    return yield* runtime.withCliRuntime(({ kernel }) => options.use(kernel), runtimeOptions)
  })

/**
 * One generated command: the input from `--input`, the positional id and the flags; required fields checked with the
 * flag that sets them; destructive calls confirmed (`--yes`, or a y/n on a terminal); then one `invokeEncoded`, so the
 * kernel validates the input against the operation's Schema exactly as for MCP and agents.
 */
export const callGenerated = (options: {
  readonly command: GeneratedCommand
  readonly values: ReadonlyArray<unknown>
  /** One per `command.positionals`: a string, every remaining argument (variadic), or nothing. */
  readonly positionals: ReadonlyArray<string | ReadonlyArray<string> | undefined>
  readonly input: string | undefined
  readonly yes: boolean
  readonly target?: CallTarget
}) =>
  Effect.gen(function* () {
    const command = options.command
    const operationId = command.exposed.operation
    const usage = `mao ${command.path.join(' ')}`
    const target = options.target ?? { _tag: 'Local' }
    const input = waitByDefault(command, yield* generatedInput(options), target._tag === 'Remote')
    // The call did not wait only when the input sent says so: then the server owns the run and the caller is told how to follow it.
    const returnsAtOnce = target._tag === 'Remote' && waitIsDefaulted(command, input)
    const missing = command.fields.filter(field => field.required && getAt(input, field.key) === undefined)
    if (missing.length > 0) {
      const argumentOf = (field: FieldSpec) => command.positionals.find(each => each.field.flag === field.flag)
      const spelled = (field: FieldSpec) => {
        const positional = argumentOf(field)
        return positional === undefined ? `--${field.flag}` : `<${field.flag}${positional.variadic ? '…' : ''}>`
      }
      const arguments_ = command.positionals.map(each => `<${each.field.flag}${each.variadic ? '…' : ''}>`).join(' ')
      const flags = missing.filter(field => argumentOf(field) === undefined).map(field => `--${field.flag} <${field.type}>`)
      return yield* cliErrors.failure(
        `${usage} needs ${missing.map(spelled).join(', ')}`,
        `Run \`${`${usage} ${arguments_}`.trim()}${flags.length === 0 ? '' : ` ${flags.join(' ')}`}\`, or pass the whole input with --input; \`${usage} --help\` lists every flag.`,
        'missing_required',
      )
    }
    if (command.destructive) {
      // An optional opt-in: the call without it changes nothing and answers what the confirmed one would do.
      const preview =
        command.previewFirst && !options.yes
          ? target._tag === 'Remote'
            ? yield* onServer(target, server =>
                Effect.flatMap(
                  Effect.promise(() => import('../remote.ts')),
                  remote => remote.invokeServer(server, { id: operationId, output: Schema.Unknown }, input),
                ),
              )
            : yield* locally({
                command,
                use: kernel => kernel.invokeEncoded(operationId, input).pipe(Effect.mapError(cliErrors.renderError)),
              })
          : undefined
      if (preview !== undefined) yield* Effect.flatMap(formats.prettyJson(preview), text => Effect.flatMap(Output, out => out.line(text)))
      const accepted = yield* confirm({
        yes: options.yes,
        question:
          preview === undefined ? `${operationId} ${JSON.stringify(input)}: ${command.exposed.description}` : `${operationId}: apply the preview above?`,
        unattended: { message: `${usage} is destructive and needs a confirmation`, hint: `Re-run with --yes once you are sure: \`${usage} … --yes\`.` },
      })
      if (!accepted) return yield* cliErrors.failure(`${operationId} was not called`, 'Nothing changed. Re-run with --yes to confirm.', 'not_applied')
    }
    const final = command.confirmKey === undefined ? input : setAt(input, [command.confirmKey], true)
    /**
     * `mao web login` must name the address the running `mao serve` bound: a link minted from config alone can point at a
     * port nothing listens on. The preflight is loaded on demand, so a generated command never pulls it (or its HTTP client).
     */
    const sent =
      target._tag === 'Local' && operationId === 'web.login' && final['origin'] === undefined
        ? yield* Effect.promise(() => import('../served.ts')).pipe(
            Effect.flatMap(module => module.served.requireOrigin),
            Effect.map(value => setAt(final, ['origin'], value)),
          )
        : final
    const spec = command.exposed.render
    /** `format` calls a Formatter spec's operation where the call itself ran, so both render the same text. */
    const renderWith = (
      output: unknown,
      format: (formatter: string, formatterInput: unknown) => Effect.Effect<typeof RenderFormatterOutput.Type, CliFailure>,
    ) =>
      Effect.gen(function* () {
        if (spec === undefined || (yield* CliSettings).json) return { output, rendered: undefined }
        if (spec._tag !== 'Formatter') return { output, rendered: renderOutput({ spec, output, input: final }) }
        return { output, rendered: renderedFromFormatter(yield* format(spec.operation, { operation: operationId, input: final, output })) }
      })
    const { output, rendered } =
      target._tag === 'Remote'
        ? yield* onServer(target, server =>
            Effect.flatMap(
              Effect.promise(() => import('../remote.ts')),
              remote =>
                Effect.flatMap(remote.invokeServer(server, { id: operationId, output: Schema.Unknown }, final), output =>
                  renderWith(output, (formatter, formatterInput) =>
                    remote.invokeServer(server, { id: formatter, output: RenderFormatterOutput }, formatterInput),
                  ),
                ),
            ),
          )
        : yield* locally({
            command,
            use: kernel =>
              Effect.flatMap(kernel.invokeEncoded(operationId, sent).pipe(Effect.mapError(cliErrors.renderError)), output =>
                renderWith(output, (formatter, formatterInput) =>
                  kernel
                    .invokeEncoded(formatter, formatterInput)
                    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(RenderFormatterOutput)), Effect.mapError(cliErrors.renderError)),
                ),
              ),
          })
    const out = yield* Output
    yield* render(
      output,
      rendered !== undefined
        ? Effect.forEach(rendered.lines, line => (line.status ? out.status(line.text) : out.line(line.text)), { discard: true })
        : typeof output === 'string'
          ? out.line(output)
          : Effect.flatMap(formats.prettyJson(output), text => out.line(text)),
    )
    const hint = returnsAtOnce ? watchHint(output) : undefined
    if (hint !== undefined) yield* out.status(hint)
    // A command whose output is a verdict exits non-zero on the failing value: the report is already on stdout, so a
    // script or a CI step that ran `mao doctor` fails with the installation instead of passing on it.
    const verdict = command.verdict
    const reported = verdict === undefined ? undefined : getAt(objectOf(output) ?? {}, verdict.field.split('.'))
    if (verdict !== undefined && reported !== undefined && verdict.fail.includes(String(reported))) {
      return yield* cliErrors.failure(
        `${usage} reported ${verdict.field} ${String(reported)}`,
        'Fix each failing entry above: its own hint says what to change, and running it again is the check.',
      )
    }
    // An empty sign-in list says which installation it read: the page's server may run under another `MAOCODE_HOME`.
    if (
      target._tag === 'Local' &&
      operationId === 'web.accessRequests' &&
      !(yield* CliSettings).json &&
      Option.exists(decodeRequestList(output), listed => listed.requests.length === 0)
    )
      yield* Effect.promise(() => import('../served.ts')).pipe(
        Effect.flatMap(module => module.served.whereRequestsWait),
        Effect.flatMap(line => out.status(line)),
      )
  })
