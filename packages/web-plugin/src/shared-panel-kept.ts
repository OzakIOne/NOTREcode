import type { TransportClient } from '@notrecode/transport/client'
import { Effect, Schema } from 'effect'
import { outbox } from './outbox.ts'

/** What a tab keeps of a shared panel's unsent changes (^pgkeept5), apart from the panel itself so a sign-out reads it cheaply. */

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
 * What a tab keeps of a panel's unsent changes, so a reload sends them (^pgkeept5). The writer and its count go on after
 * the reload: the server then knows the person's own earlier call as theirs, and answers a call it stored already with
 * its first answer.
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
 * The changes this tab has not had saved, one entry per panel under the installation and the signed-in person
 * (^pgkeept5): a reload sends them, another person never reads them, and no other tab sends an older version of them.
 */
export const keptPanels = outbox('shared-panels', KeptPanel, { keep: 'tab' })
/** How long a kept entry counts: sessionStorage ends with its tab, so this bounds only a tab left open for weeks. */
export const keptFor = 30 * 24 * 60 * 60 * 1000
/**
 * How long a reloaded tab waits for the page before it to let go of an entry. One that holds it longer is still open (a
 * duplicated tab's original) or slow to go: its changes wait aside until it is gone.
 */
export const claimPatience = 2000
type Participant = TransportClient['participant']
export const scopeOf = (participant: Participant) => `${participant.installation ?? ''}/${participant.id}`
/** The people who signed out in this tab: nothing more is kept for them until the page loads again. */
export const signedOut = new Set<string>()
/** Every change kept by this tab, for the question before a sign-out. */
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
