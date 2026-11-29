import { toolsList } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { readInput } from '../stdin.ts'
import { closestIds } from './ops.ts'

const JsonValue = Schema.fromJsonString(Schema.Json)

/**
 * The arguments of `mao tool`: one JSON object (or `-` for stdin), or httpie-style pairs generated from the tool's
 * input schema: `key=value` is a string, `key:=<json>` a number, boolean, array or object.
 */
const inputOf = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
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
 * `mao tool <id> …`: calls an exposed tool; the kernel validates the input against the tool's schema. With `--remote` the
 * catalog and the call are both the server's, so a tool it does not expose is refused here exactly as it is there.
 */
const call = (options: { readonly tool: string; readonly args: ReadonlyArray<string>; readonly target: RemoteTarget }) =>
  withCaller(options.target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const catalog = yield* caller.invoke(toolsList, { operations: [options.tool] })
      if (catalog.tools.length === 0) {
        const all = yield* caller.invoke(toolsList, {})
        const close = closestIds(
          options.tool,
          all.tools.map(tool => tool.operation),
        )
        return yield* cliErrors.failure(
          'That tool is not available in this installation.',
          `${close.length === 0 ? '' : `Did you mean ${close.map(id => `\`${id}\``).join(', ')}? `}\`mao tools\` lists the exposed tools; \`mao ops run <id>\` calls any operation.`,
          'not_found',
        )
      }
      const input: typeof Schema.Json.Type = yield* inputOf(options.args)
      yield* out.line(yield* formats.prettyJson(yield* caller.invokeEncoded(options.tool, input)))
    }),
  )

export const tools = { call }
