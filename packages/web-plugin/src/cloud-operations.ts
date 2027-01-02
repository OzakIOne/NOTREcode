import { Schema } from 'effect'

/**
 * The operation ids the provider cloud sheet calls: `cloud.places` (the remembered setup), `cloud.start` (the plan and the
 * confirmed start), `cloud.add` (a claude.ai/code session) and `cloud.check` (what a person saw for an unsure session).
 * The page that opens the sheet names them, so this package never writes a plugin's operation id itself.
 */
export const CloudOperations = Schema.Struct({
  places: Schema.String,
  start: Schema.String,
  add: Schema.String,
  check: Schema.String,
})
export type CloudOperations = typeof CloudOperations.Type
