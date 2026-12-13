import { Effect, Schema } from 'effect'
import { shouldShare, type SharedPresence } from './composer-cursors.ts'
import type { ComposerReports, SharedComposerClient } from './shared-composer.ts'
import type { DraftField } from './draft-field.ts'

/**
 * The gate between the thread composer and the shared-draft binder (plan invite-collab C7/H1): it reads
 * `presence.list` until two people watch the thread, and only then loads the binder — with the sync code and Yjs. Until
 * that answer the field is the page's own local composer, and a server without presence never loads the binder (with
 * `composer: 'off'` the plugin contributes no binder item at all).
 *
 * Presence is optional for drafts, so its answer is read by id and decoded here rather than imported from the presence
 * plugin: a server without it leaves the field local.
 */

const PresenceAnswer = Schema.Struct({
  heartbeatMillis: Schema.Number,
  watchers: Schema.Array(
    Schema.Struct({
      participant: Schema.String,
      kind: Schema.String,
      name: Schema.NullOr(Schema.String),
      stale: Schema.Boolean,
    }),
  ),
})

/** Below this the poll would spin on a server that answers a zero heartbeat; presence renews on its own cadence. */
const minimumPollMillis = 500

/** Retry interval when presence itself fails (a server without the plugin, a lost grant): still worth checking again. */
const retryMillis = 5_000

const readPresence = (client: SharedComposerClient, thread: string): Effect.Effect<SharedPresence, unknown> =>
  client.invokeById('presence.list', { thread }).pipe(Effect.flatMap(answer => Schema.decodeUnknownEffect(PresenceAnswer)(answer)))

/** Re-reads presence until two people watch the thread, then answers the view that bound it (its names label carets). */
const waitForCompany = (options: {
  readonly presenceOf: (thread: string) => Effect.Effect<SharedPresence, unknown>
  readonly threadId: string
  readonly self: string
}) =>
  Effect.gen(function* () {
    while (true) {
      const answer = yield* options.presenceOf(options.threadId).pipe(
        // Presence is a hint: any failure (absent plugin, lost read) leaves the field local and asks again later.
        Effect.catch(() => Effect.succeed(undefined)),
      )
      if (answer !== undefined && shouldShare(answer.watchers, options.self)) return answer
      yield* Effect.sleep(answer === undefined ? retryMillis : Math.max(minimumPollMillis, answer.heartbeatMillis))
    }
  })

export interface BindWhenSharedOptions {
  readonly client: SharedComposerClient
  readonly threadId: string
  readonly field: DraftField
  /** The caret container; the binder finds it next to the field when omitted. */
  readonly container?: HTMLElement | null | undefined
  readonly report: ComposerReports
  /** Test seam; defaults to `presence.list` on the client. */
  readonly presenceOf?: (thread: string) => Effect.Effect<SharedPresence, unknown>
  readonly session?: string
}

/**
 * Waits for a second person in the thread, then hands the field to the binder for as long as it is mounted. Never
 * succeeds: the composer is the page's for the thread's lifetime.
 */
export const bindWhenShared = (options: BindWhenSharedOptions) =>
  Effect.gen(function* () {
    const presenceOf = options.presenceOf ?? ((thread: string) => readPresence(options.client, thread))
    const company = yield* waitForCompany({ presenceOf, threadId: options.threadId, self: options.client.participant.id })
    const { bindSharedComposer } = yield* Effect.promise(() => import('./shared-composer.ts'))
    return yield* bindSharedComposer({
      client: options.client,
      threadId: options.threadId,
      field: options.field,
      container: options.container,
      report: options.report,
      session: options.session,
      company,
    })
  })
