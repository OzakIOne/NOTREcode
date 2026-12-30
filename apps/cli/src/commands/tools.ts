import { Effect, Schema } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { readInput } from '../stdin.ts'
import { closestIds } from '@notrecode/runtime-contracts/closest-ids'

const JsonValue = Schema.fromJsonString(Schema.Json)

/**
 * The operation ids `tools.list` lists: the one asked for, or every exposed id when `operations` is omitted. The contract
 * is read by `../exposed/manifest.ts` (`listedToolIds`) instead of here: the call goes through the caller, so a `--remote`
 * run asks the server, and `notre tool` stays a command rather than an MCP plugin module.
 */
const listedIds = exposedManifest.listedToolIds
const listedCatalog = exposedManifest.listedToolCatalog

/** Tools one page holds when `--limit` is omitted: a screenful of ids, not the whole catalog. */
const defaultToolsLimit = 40

/**
 * `notre tools`: the ids this installation exposes, one per line, a page at a time. It reads `tools.ids`, which lists the
 * same selection `tools.list` does without building one JSON Schema per tool — the schemas are what made this read 8 s for
 * 180 KB — and points at `notre tools describe <id…>`, which keeps them. The MCP surface keeps asking `tools.list` with
 * its schemas: the default there is unchanged.
 */
const list = (options: {
  readonly limit: number
  readonly offset: number
  readonly query: string | undefined
  readonly operations: ReadonlyArray<string>
  readonly include: ReadonlyArray<string>
  readonly exclude: ReadonlyArray<string>
  readonly scope: 'exposed' | 'all' | undefined
  readonly target: RemoteTarget
}) =>
  withCaller(options.target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const catalog = yield* listedCatalog(caller, {
        operations: options.operations,
        include: options.include,
        exclude: options.exclude,
        scope: options.scope,
      })
      const wanted = options.query?.toLowerCase()
      const matched = catalog.operations.filter(id => wanted === undefined || id.toLowerCase().includes(wanted)).toSorted()
      const page = matched.slice(options.offset, options.offset + options.limit)
      const more = Math.max(0, matched.length - options.offset - page.length)
      yield* render(
        { tools: page.map(id => ({ id })), total: matched.length, offset: options.offset, more },
        Effect.gen(function* () {
          for (const id of page) yield* out.line(id)
          const shown = `${String(page.length)} of ${String(matched.length)} tools`
          const continuation = more > 0 ? ` · --offset ${String(options.offset + page.length)} continues` : ''
          const filter = wanted === undefined ? '' : ` matching “${options.query ?? ''}”`
          yield* out.status(`${shown}${filter}${continuation} · \`notre tools describe <id…>\` prints the schemas; \`notre tools --limit <n>\` pages them`)
        }),
      )
    }),
  )

/**
 * The arguments of `notre tool`: one JSON object (or `-` for stdin), or httpie-style pairs generated from the tool's
 * input schema: `key=value` is a string, `key:=<json>` a number, boolean, array or object.
 */
const inputOf = Effect.fn('input of')(function* (args: ReadonlyArray<string>) {
  const [first] = args
  if (first === undefined) return {}
  if (args.length === 1 && (first === '-' || first.trimStart().startsWith('{')))
    return yield* Effect.flatMap(readInput(first), text => Schema.decodeUnknownEffect(JsonValue)(text)).pipe(
      Effect.mapError(error => cliErrors.failure(`the input is not JSON: ${error.message}`, 'Pass one JSON object, or key=value pairs.', 'invalid_value')),
    )
  const entries = yield* Effect.forEach(args, arg => {
    const raw = /^([^=:]+):=(.*)$/su.exec(arg)
    if (raw?.[1] !== undefined && raw[2] !== undefined) {
      const key = raw[1]
      return Schema.decodeUnknownEffect(JsonValue)(raw[2]).pipe(
        Effect.map(value => [key, value] as const),
        Effect.mapError(() =>
          cliErrors.failure(`${key}:= takes JSON, got ${raw[2]}`, `Quote strings with key=value instead, e.g. ${key}=text.`, 'invalid_value'),
        ),
      )
    }
    const pair = /^([^=]+)=(.*)$/su.exec(arg)
    if (pair?.[1] !== undefined && pair[2] !== undefined) return Effect.succeed([pair[1], pair[2]] as const)
    return Effect.fail(
      cliErrors.failure(`cannot read argument ${arg}`, 'Pass key=value (string), key:=<json> (other types), or one JSON object.', 'invalid_value'),
    )
  })

  return Object.fromEntries(entries)
})

/**
 * `notre tool <id> …`: calls an exposed tool; the kernel validates the input against the tool's schema. With `--remote` the
 * catalog and the call are both the server's, so a tool it does not expose is refused here exactly as it is there.
 */
const call = (options: { readonly tool: string; readonly args: ReadonlyArray<string>; readonly target: RemoteTarget }) =>
  withCaller(options.target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const matched = yield* listedIds(caller, [options.tool])
      if (matched.length === 0) {
        const close = closestIds(options.tool, yield* listedIds(caller))
        return yield* cliErrors.failure(
          `${options.tool} is not an exposed tool`,
          `${close.length === 0 ? '' : `Did you mean ${close.join(', ')}? `}\`notre tools\` lists the exposed tools; \`notre ops run <id>\` calls any operation.`,
          'not_found',
        )
      }
      const input: typeof Schema.Json.Type = yield* inputOf(options.args)
      yield* out.line(yield* formats.prettyJson(yield* caller.invokeEncoded(options.tool, input)))
    }),
  )

export const tools = { call, list, defaultToolsLimit }
