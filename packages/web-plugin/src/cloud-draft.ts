import { Schema } from 'effect'

/**
 * What a person typed in a provider cloud's sheet (`Runs on` › Codex cloud… / Claude Code cloud…), kept by the new-thread
 * page while the sheet is closed so the next open restores it. Its own module, like `add-machine-draft.ts`: the thread panel
 * keeps the draft in its model without loading the lazy sheet. A cloud pick is never remembered as the default.
 */
export const CloudDraft = Schema.Struct({
  /** The message the sheet sends, as the person edited it; `null` until they edit it, so the composer's text is shown. */
  message: Schema.NullOr(Schema.String),
  /** Codex: the environment id the sheet sends to. */
  environment: Schema.String,
  /** Codex: the disposable clone the start is checked from. */
  clone: Schema.String,
  /** Codex: the person ticked that the GitHub app has access, for the environment and clone shown. */
  verified: Schema.Boolean,
  /** Claude Code: the session link or id pasted back after the claude.ai page. */
  link: Schema.String,
})
export type CloudDraft = typeof CloudDraft.Type

export const emptyCloudDraft: CloudDraft = { message: null, environment: '', clone: '', verified: false, link: '' }
