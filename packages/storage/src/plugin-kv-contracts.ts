import { Schema } from 'effect'

/** What crosses a plugin contract about stored plugin values. No database code here: the web page loads these too. */

/** What a plugin's value is stored under: the installation as a whole, or one project, thread or person. */
export const PluginKvOwner = Schema.Union([
  Schema.Struct({ scope: Schema.Literal('installation') }),
  Schema.Struct({ scope: Schema.Literals(['project', 'thread', 'person']), id: Schema.String }),
])
export type PluginKvOwner = typeof PluginKvOwner.Type

export class PluginKvFailure extends Schema.TaggedError<PluginKvFailure>()('PluginKvFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const PluginKvData = Schema.Array(
  Schema.Struct({
    plugin: Schema.String,
    owner: PluginKvOwner,
    key: Schema.String,
    value: Schema.Json,
  }),
)
