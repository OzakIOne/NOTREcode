import { Record, Schema } from 'effect'

/**
 * How the page calls a query a plugin's UI contribution names (a `MentionSource`, a `PaletteScope`): the placeholders
 * its `input` holds, and the failure that says the plugin is off, which leaves its rows out instead of reporting an error.
 */

/** What a placeholder stands for: `{query}` the text typed, `{threadId}` the focused thread, `{limit}` and `{targets}` whole values. */
interface Placeholders {
  readonly query: string
  readonly threadId: string
  readonly project?: string | undefined
  readonly limit: number
  readonly targets?: ReadonlyArray<string>
}

/** An `input` with `{query}` and `{threadId}` filled in its strings, `{limit}` and `{targets}` as the whole value. */
const inputOf = (template: Record.ReadonlyRecord<string, Schema.Json>, values: Placeholders): Record.ReadonlyRecord<string, Schema.Json> =>
  Record.map(template, (value): Schema.Json => {
    if (value === '{project}') return values.project ?? ''
    if (value === '{limit}') return values.limit
    if (value === '{targets}') return [...(values.targets ?? [])]
    return typeof value === 'string' ? value.replaceAll('{query}', values.query).replaceAll('{threadId}', values.threadId) : value
  })

/** The operation is unregistered, or not exposed to this page: its plugin is off. */
const OffFailure = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('UnknownOperation') }),
  Schema.Struct({ _tag: Schema.Literals(['OperationDenied', 'UnknownOperation']) }),
])

export class SourceReads {
  static readonly inputOf = inputOf
  static readonly pluginOff = Schema.is(OffFailure)
}
