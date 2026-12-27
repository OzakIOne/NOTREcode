import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { NotificationKinds, type ProducedNotificationKind } from '@notrecode/runtime-contracts/notifications'
import { Clock, Duration, Effect, Schema } from 'effect'

/** The producer the notice is published under; the inbox accepts this kind from it only. */
const producer: Participant = { id: 'browser-use', kind: 'service' }

/** An agent waits for the owner: an answer on the card of its thread, or a step in the tab it handed over. */
const chromeWaitsKind = NotificationKinds.define({
  id: 'browser-use.waits',
  title: 'An agent in your Chrome waits for you',
  version: 1,
  producer: 'browser-use',
  severity: 'blocking',
  payload: Schema.Struct({}),
})

export const chromeNotificationKinds: ReadonlyArray<ProducedNotificationKind> = [{ kind: chromeWaitsKind, owner: { ...producer, installation: null } }]

/** What a thread waits for the owner for, and for how long at most. */
export interface ChromeWait {
  readonly title: string
  readonly body: string
  readonly within: Duration.Input
}

/** One row per thread: a thread asks one thing at a time. */
const rowOf = (threadId: string) => `browser-use:${threadId}`.slice(0, 400)

const asProducer =
  (threadId: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      withInvocation({ participant: producer, scope: { thread: threadId }, correlationId: rowOf(threadId).slice(0, 200) }),
      Effect.provideService(CallerGrant, undefined),
    )

/** The inbox row of a waiting agent. Nothing happens without an inbox: the card in the thread is where the answer goes. */
export const ChromeNotices = {
  open: (threadId: string, wait: ChromeWait) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* NotificationKinds.publish({
        kind: chromeWaitsKind,
        payload: {},
        audience: { _tag: 'Owner' },
        // Each question is an event of its own: a repeated id would leave the row as the last answer closed it.
        eventId: `${now}@${rowOf(threadId)}`.slice(0, 200),
        dedupeKey: rowOf(threadId),
        subject: { kind: 'thread', id: threadId, thread: threadId },
        title: wait.title.slice(0, 200),
        body: wait.body.slice(0, 2000),
        occurredAt: now,
        // A server that stops meanwhile never closes the row, and no answer can come after this.
        expiresAt: now + Duration.toMillis(wait.within),
      })
    }).pipe(asProducer(threadId)),
  close: (threadId: string) =>
    Effect.gen(function* () {
      yield* NotificationKinds.resolve({
        kind: chromeWaitsKind,
        dedupeKey: rowOf(threadId),
        resolution: 'resolved',
        resolvedAt: yield* Clock.currentTimeMillis,
      })
    }).pipe(asProducer(threadId)),
}
