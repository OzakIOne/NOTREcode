import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { NotificationKinds, type ProducedNotificationKind } from '@notrecode/runtime-contracts/notifications'
import { Clock, Effect, Schema } from 'effect'

export const unconfirmed = 'Codex did not confirm. Check in Codex; nothing is tried again.'
const producer: Participant = { id: 'codex-resets', kind: 'service' }
const shared = {
  look: { icon: 'key', label: 'Saved reset' },
  version: 1,
  severity: 'info',
  settingsLabel: 'Saved reset',
  payload: Schema.Struct({ account: Schema.String }),
} as const
const unresolvedKind = NotificationKinds.define({
  ...shared,
  id: 'codex-resets.unresolved',
  producer: 'codex-resets',
  title: 'Saved reset could not be confirmed',
})
const usedKind = NotificationKinds.define({
  ...shared,
  id: 'codex-resets.used',
  producer: 'codex-resets',
  title: 'Saved reset used',
  settingsLabel: 'Saved reset used',
})
export const kinds: ReadonlyArray<ProducedNotificationKind> = [unresolvedKind, usedKind].map(kind => ({ kind, owner: { ...producer, installation: null } }))

const reasons = { week: 'The week was used up.', expiry: 'It was about to expire.', person: 'Used by hand.' }

export class ResetNotice {
  private static readonly publish = Effect.fn('codex-resets notify')(function* (notice: {
    kind: typeof usedKind
    account: string
    at: number
    title: string
    body: string
    urgency?: 'warning'
  }) {
    const { kind, account, at, ...rest } = notice
    const eventId = [kind.id, account, at].join(':')
    yield* NotificationKinds.publish({
      ...rest,
      kind,
      payload: { account },
      audience: { _tag: 'Owner' },
      eventId,
      dedupeKey: eventId,
      subject: { kind: 'account', id: account, label: account },
      url: '/?settings=plugin:ai-accounts.accounts',
      occurredAt: yield* Clock.currentTimeMillis,
    }).pipe(withInvocation({ participant: producer, scope: {}, correlationId: eventId }), Effect.provideService(CallerGrant, undefined))
  })

  static readonly unresolved = (account: string, at: number) =>
    ResetNotice.publish({ kind: unresolvedKind, account, at, title: 'Saved reset unconfirmed for ' + account, body: unconfirmed, urgency: 'warning' })

  /** The one line a person gets after each use: which account, why, and how many are left. */
  static readonly used = Effect.fn(function* (account: string, why: keyof typeof reasons, left: number) {
    const at = yield* Clock.currentTimeMillis
    const body = `${reasons[why]} ${left === 0 ? 'No saved reset left.' : `${left} saved ${left === 1 ? 'reset' : 'resets'} left.`}`
    yield* ResetNotice.publish({ kind: usedKind, account, at, title: 'Saved reset used for ' + account, body })
  })
}
