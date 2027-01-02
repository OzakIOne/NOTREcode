import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { NotificationKinds, type ProducedNotificationKind, type PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Effect, Schema } from 'effect'
import { type Fire } from './contracts.ts'

/** The producer identity a failed trigger is published under; the center accepts the kind from this owner only. */
const triggersProducer: Participant = { id: 'triggers', kind: 'service' }

/**
 * A trigger whose action did not do its work. The payload names the trigger and the firing that failed; the readable
 * text is the notification's own title and body, never the recorded error.
 */
const triggerFailedKind = NotificationKinds.define({
  id: 'triggers.failed',
  title: 'A trigger failed',
  version: 1,
  producer: 'triggers',
  severity: 'failed',
  payload: Schema.Struct({
    triggerId: Schema.String.check(Schema.isMaxLength(200)),
    fireId: Schema.String.check(Schema.isMaxLength(200)),
  }),
})

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
export const triggerNotificationKinds: ReadonlyArray<ProducedNotificationKind> = [
  { kind: triggerFailedKind, owner: { ...triggersProducer, installation: null } },
]

/**
 * One trigger is one row: a later firing that fails, the retry of the firing that already failed and a source that keeps
 * restarting from its backoff all update that row instead of stacking another. The revision is the fire's own time, so
 * an older failure never overwrites a newer one.
 */
const triggerFailedDedupeKey = (triggerId: string): string => `trigger.failed:${triggerId}`.slice(0, 400)

/** What one failing firing says, and the person it belongs to. */
export interface FailedTrigger {
  /** Whoever created the trigger: its failure is theirs to fix, and their inbox gets the notice. */
  readonly creator: Participant
  readonly fire: Fire
}

/** The failure in the fire's own words, then both ways to come back from it. */
const body = (fire: Fire): string =>
  [
    fire.reason.slice(0, 1_200),
    `Fix that, then run it again with \`notre triggers run-now ${fire.triggerId}\`. To stop it, \`notre triggers disable ${fire.triggerId}\`; its history stays in \`notre triggers history ${fire.triggerId}\`.`,
  ].join('\n\n')

/**
 * One neutral event, published as the triggers producer: a center stores it if one is loaded, and nothing happens when
 * it is not, so a fire never depends on the inbox. `triggers.history` stays the record either way.
 */
export const publishTriggerFailed = Effect.fn('trigger failed publish')(function* (failed: FailedTrigger): Effect.fn.Return<PublishReceipt, never, Kernel> {
  const { fire, creator } = failed
  const dedupeKey = triggerFailedDedupeKey(fire.triggerId)

  return yield* NotificationKinds.publish({
    kind: triggerFailedKind,
    payload: { triggerId: fire.triggerId.slice(0, 200), fireId: fire.id.slice(0, 200) },
    audience: { _tag: 'Participant', participant: creator.id },
    eventId: dedupeKey.slice(0, 200),
    dedupeKey,
    sourceRevision: fire.at,
    subject: { kind: 'trigger', id: fire.triggerId.slice(0, 200), label: fire.triggerName.slice(0, 200) },
    title: `${fire.triggerName} failed`.slice(0, 200),
    body: body(fire).slice(0, 2_000),
    occurredAt: fire.at,
  }).pipe(
    withInvocation({
      participant: triggersProducer,
      scope: {},
      correlationId: `trigger-notification:${fire.triggerId}`.slice(0, 200),
    }),
    Effect.provideService(CallerGrant, undefined),
  )
})
