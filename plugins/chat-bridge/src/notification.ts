import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { type NotificationKind, NotificationKinds, type NotificationSubject } from '@notrecode/runtime-contracts/notifications'
import { Effect, Schema } from 'effect'
import { type ChatGuestRights, chatBridgeApproveGuest, chatBridgeDenyGuest } from './contracts.ts'
import type { GuestRequest } from './store.ts'

/** The producer a waiting guest is published under; the center accepts the kind from this owner only. */
const producer: Participant = { id: 'chat-bridge', kind: 'service' }

/** The row's subject is the guest, in their thread. */
const waitingGuest = (subject: NotificationSubject) => ({ thread: subject.thread ?? '', guest: subject.id })

const answers = [
  NotificationKinds.action({
    descriptor: { id: 'approve', label: 'Approve', fields: [], style: 'primary' },
    target: chatBridgeApproveGuest,
    fixed: waitingGuest,
    outcome: 'resolve',
  }),
  NotificationKinds.action({
    descriptor: { id: 'deny', label: 'Deny', fields: [], style: 'danger' },
    target: chatBridgeDenyGuest,
    fixed: waitingGuest,
    outcome: 'resolve',
  }),
]

const guestRequestKind = NotificationKinds.define({
  id: 'chat-bridge.guest-request',
  title: 'Someone in chat waits to talk to a thread',
  version: 1,
  producer: producer.id,
  severity: 'blocking',
  actions: answers,
  payload: Schema.Struct({
    name: Schema.String.check(Schema.isMaxLength(60)),
    platform: Schema.String.check(Schema.isMaxLength(32)),
    thread: Schema.String.check(Schema.isMaxLength(200)),
  }),
})

/** The kind the center accepts from this producer, registered through the built-in entry. */
export const chatBridgeNotificationKinds: ReadonlyArray<{
  readonly kind: NotificationKind<unknown>
  readonly owner: { readonly id: string; readonly kind: Participant['kind']; readonly installation: string | null }
}> = [{ kind: guestRequestKind, owner: { ...producer, installation: null } }]

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

/** The one inbox row a waiting guest has. Asked again after guests were off, it is another row. */
export class GuestRequests {
  static readonly key = (request: Pick<GuestRequest, 'thread' | 'guest' | 'askedAt'>) =>
    `${guestRequestKind.id}:${request.thread}:${request.guest}:${request.askedAt}`

  /** In-process, as the kind's registered producer: the center accepts it from nobody else. */
  static readonly #asProducer = <A, E, R>(kernel: KernelShape, effect: Effect.Effect<A, E, R>, key: string) =>
    effect.pipe(
      Effect.provideService(Kernel, kernel),
      withInvocation({ participant: producer, scope: {}, correlationId: key }),
      Effect.provideService(CallerGrant, undefined),
    )

  /** Raises the request to the person who turned guests on; false when no inbox took it. */
  static readonly ask = (
    kernel: KernelShape,
    input: {
      readonly request: GuestRequest
      /** The first post, so the person can tell who this is. */
      readonly text: string
      readonly person: string
      readonly thread: string
      readonly platform: string
      readonly rights: Exclude<ChatGuestRights, 'off'>
    },
  ) => {
    const { request } = input
    const key = GuestRequests.key(request)
    const named = `--thread ${request.thread} --guest ${request.guest}`
    const may = input.rights === 'queue' ? 'read this thread and send its agent messages' : 'read this thread and comment on it'
    return GuestRequests.#asProducer(
      kernel,
      NotificationKinds.publish({
        kind: guestRequestKind,
        payload: { name: request.name, platform: request.platform, thread: request.thread },
        audience: { _tag: 'Participant', participant: input.person },
        eventId: key,
        dedupeKey: key,
        subject: { kind: guestRequestKind.id, id: request.guest, label: request.name, thread: request.thread },
        title: clip(`${request.name} on ${input.platform} asks to talk to “${input.thread}”`, 200),
        body: `They wrote: “${clip(input.text.replaceAll(/\s+/gu, ' '), 300)}”. Approve lets them ${may}. Approve: \`notre chat-bridge approve-guest ${named}\` · deny: \`notre chat-bridge deny-guest ${named}\`.`,
        actions: answers.map(answer => answer.descriptor),
        occurredAt: request.askedAt,
      }),
      key,
    ).pipe(
      Effect.map(receipt => receipt._tag === 'Accepted'),
      Effect.catchCause(cause => Effect.as(Effect.logWarning('a waiting chat guest did not reach the inbox', { cause: String(cause) }), false)),
    )
  }

  /** Closes the row once the guest is answered, or no longer waits. */
  static readonly close = (kernel: KernelShape, request: GuestRequest, at: number) => {
    const key = GuestRequests.key(request)
    return GuestRequests.#asProducer(
      kernel,
      NotificationKinds.resolve({ kind: guestRequestKind, dedupeKey: key, resolution: 'resolved', resolvedAt: at }),
      key,
    ).pipe(
      Effect.asVoid,
      Effect.catchCause(cause => Effect.logWarning('the request of a chat guest stays in the inbox', { cause: String(cause) })),
    )
  }
}
