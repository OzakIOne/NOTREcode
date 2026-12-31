import type { Participant } from '@notrecode/kernel/invocation'
import { type NotificationAction, NotificationKinds, type ProducedNotificationKind } from '@notrecode/runtime-contracts/notifications'
import { Schema } from 'effect'
import { threadsDecide } from './contracts.ts'

/** The producer identity an ask to edit is published under; the center accepts the kind from this owner only. */
export const membersProducer: Participant = { id: 'members', kind: 'service' }

const decisions = [
  NotificationKinds.action({
    descriptor: { id: 'allow', label: 'Allow', fields: [], style: 'primary' },
    target: threadsDecide,
    fixed: subject => ({ request: subject.id, allow: true }),
    outcome: 'resolve',
  }),
  NotificationKinds.action({
    descriptor: { id: 'refuse', label: 'Refuse', fields: [], style: 'danger' },
    target: threadsDecide,
    fixed: subject => ({ request: subject.id, allow: false }),
    outcome: 'resolve',
  }),
]

/**
 * A person who may only look at a thread's shared panels asks to edit them. The managers of the thread get it with Allow
 * and Refuse, each running `threads.decide` on the request. The payload names the thread only: the asker's note is
 * never put here, so no agent reads it through a notification.
 */
export const editRequestKind = NotificationKinds.define({
  id: 'members.edit-request',
  title: 'Someone asks to edit a shared thread',
  version: 1,
  producer: membersProducer.id,
  severity: 'blocking',
  actions: decisions,
  payload: Schema.Struct({ thread: Schema.String.check(Schema.isMaxLength(200)) }),
})

export const editRequestActions: ReadonlyArray<NotificationAction> = decisions.map(action => action.descriptor)

/** One ask is one notification: the first answer, from any decider, closes the same row for all of them. */
export const editRequestDedupeKey = (requestId: string): string => `members.edit-request:${requestId}`

/** The kind the center accepts from this producer, declared on the `members` entry. */
export const membersNotificationKinds: ReadonlyArray<ProducedNotificationKind> = [{ kind: editRequestKind, owner: { ...membersProducer, installation: null } }]
