import type { TransportClient } from '@notrecode/transport/client'
import { Effect, Schema } from 'effect'
import { outbox } from './outbox.ts'

/** What this browser keeps of a shared panel's unsent changes (^pgkeept5, ^pgrcvr4t), apart from the panel itself so a sign-out reads it cheaply. */

const KeptChangeSchema = Schema.Struct({
  key: Schema.String,
  value: Schema.optionalKey(Schema.Json),
  base: Schema.Number,
  was: Schema.optionalKey(Schema.Json),
  group: Schema.optionalKey(Schema.Number),
  unpressed: Schema.optionalKey(Schema.Literal(true)),
  tries: Schema.optionalKey(Schema.Number),
})

/**
 * What this browser keeps of a panel's unsent changes, so a reload, or the same person's next tab, sends them (^pgkeept5,
 * ^pgrcvr4t). The writer and its count go on after the reload: the server then knows the person's own earlier call as
 * theirs, and answers a call it stored already with its first answer.
 */
export const KeptPanel = Schema.Struct({
  writer: Schema.String,
  count: Schema.Number,
  groups: Schema.Number,
  sending: Schema.NullOr(Schema.Struct({ count: Schema.Number, single: Schema.Boolean, together: Schema.Boolean, changes: Schema.Array(KeptChangeSchema) })),
  singles: Schema.Array(KeptChangeSchema),
  waiting: Schema.Array(KeptChangeSchema),
})
export type KeptPanel = typeof KeptPanel.Type
export type KeptChange = typeof KeptChangeSchema.Type

/**
 * The changes this browser has not had saved, one entry per panel and writer under the installation and the signed-in
 * person (^pgkeept5, ^pgrcvr4t): a reload or another tab of this person sends them, another person never reads them, and
 * no tab sends an older version of them over a newer one. Kept in the browser's own storage, so closing the tab loses
 * nothing; a panel's entry is named after its writer, so that two tabs of one panel never overwrite each other's.
 */
export const keptPanels = outbox('shared-panels', KeptPanel)
/**
 * How long a kept change counts, counted from the moment it was kept: a browser nobody came back to sends nothing it
 * kept over a month ago, which a newer value has most likely passed by then.
 */
export const keptFor = 30 * 24 * 60 * 60 * 1000
/**
 * How long a page waits for the page before it to let go of an entry. One that holds it longer is still open (another
 * tab of the same person) or slow to go: its changes wait aside until it is gone.
 */
export const claimPatience = 2000
type Participant = TransportClient['participant']
export const scopeOf = (participant: Participant) => `${participant.installation ?? ''}/${participant.id}`
/** The people who signed out in this page: nothing more is kept for them until the page loads again. */
export const signedOut = new Set<string>()
/** Every change kept in this browser, for the question before a sign-out. */
const keptCount = () =>
  keptPanels
    .readAll()
    .reduce((sum, { body }) => sum + new Set([...(body.sending?.changes ?? []), ...body.singles, ...body.waiting].map(change => change.key)).size, 0)

/** What the page tells a person before they sign out, and what it deletes when they did. */
export class KeptChanges {
  static readonly count = keptCount
  static readonly forget = (participant: Participant) =>
    Effect.sync(() => {
      signedOut.add(scopeOf(participant))
      keptPanels.dropAll()
    })
}
