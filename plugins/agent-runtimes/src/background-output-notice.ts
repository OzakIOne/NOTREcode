import { agentStopBackgroundCommand } from '@notrecode/agent-loop/contracts'
import { agentRuntimesProducer } from '@notrecode/agent-runtime-contracts/notifications'
import { CallerGrant, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { processState } from '@notrecode/kernel/process-state'
import { type NotificationKind, NotificationKinds, type PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { threadsTree } from '@notrecode/threads/contracts'
import type { PersonNotices } from './output-guard.ts'
import { Clock, Effect, Option, Schema } from 'effect'

/**
 * The person's own notice about a background command whose output grows too large, with one Stop. It is the inbox's
 * notice, not the agent's steer (`output-guard.ts` keeps that text). One row per thread and call: the notice then says
 * what happened to the command: stopped (Claude Code's own end line), ended by itself, or not stopped, with the reason.
 * `backgroundOutputPersonNotice` turns it on; it is off by default.
 */

/** Whether the person's notice is on for a runtime definition: only an explicit `true` turns it on. */
const personNoticeOn = (definition: { readonly backgroundOutputPersonNotice?: boolean | undefined }): boolean =>
  definition.backgroundOutputPersonNotice === true

/** The one row of one command of one thread. */
const backgroundOutputKey = (input: { readonly threadId: string; readonly callId: string }): string =>
  `agent-runtimes.background-output:${input.threadId}:${input.callId}`.slice(0, 400)

/** The Stop the row offers: the operation the command runs for, with the thread and the call that started the command. */
const stopAction = NotificationKinds.action({
  descriptor: { id: 'stop', label: 'Stop', fields: [], style: 'danger' },
  target: agentStopBackgroundCommand,
  fixed: subject => ({ threadId: subject.thread ?? '', id: subject.id }),
})

type BackgroundOutputState = 'writing' | 'stopped' | 'ended' | 'unstopped'

const BoundedText = Schema.String.check(Schema.isMaxLength(200))

/** What one row says of its command now. `state` moves forward: writing, then one of the three ends. */
export const backgroundOutputKind = NotificationKinds.define({
  id: 'agent-runtimes.background-output',
  title: 'A background command writes a lot of output',
  look: { icon: 'terminal', label: 'Command' },
  version: 1,
  producer: 'agent-runtimes',
  severity: 'info',
  actions: [stopAction],
  payload: Schema.Struct({
    taskId: BoundedText,
    callId: BoundedText,
    name: BoundedText,
    size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    state: Schema.Literals(['writing', 'stopped', 'ended', 'unstopped'] as const),
  }),
})

/** The words and offers of one row state: Stop only while the command writes, the warning only then. */
const noticeOf = (input: {
  readonly threadTitle: string
  readonly recipient: string
  readonly callId: string
  readonly taskId: string
  readonly name: string
  readonly size: number
  readonly state: BackgroundOutputState
  /** Why a stop did not stop it, in a sentence (`unstopped`). */
  readonly reason?: string | undefined
}) => {
  const thread = input.threadTitle === '' ? 'a thread' : `"${input.threadTitle}"`
  const command = input.name === '' ? 'The command' : `"${input.name}"`
  const writing = input.state === 'writing'
  const words = {
    writing: {
      title: `A background command in ${thread} is writing a lot of output`,
      body: `${command} has written ${TextKit.bytes(input.size)}. Stop ends that command; its output file stays until it is emptied.`,
    },
    stopped: {
      title: `The background command in ${thread} was stopped`,
      body: `Claude Code confirmed that ${command} ended. The turn and the other commands went on.`,
    },
    ended: {
      title: `The background command in ${thread} ended by itself`,
      body: `${command} finished before it was stopped.`,
    },
    unstopped: {
      title: `The background command in ${thread} could not be stopped`,
      body: input.reason ?? 'Claude Code did not say that it ended.',
    },
  }[input.state]

  const urgency = writing ? ('warning' as const) : undefined
  return {
    payload: { taskId: input.taskId, callId: input.callId, name: input.name, size: input.size, state: input.state },
    title: words.title,
    body: words.body,
    actions: writing ? [stopAction.descriptor] : [],
    urgency,
  }
}

/** The title of a thread, for a row's words; the thread's id when it cannot be read. */
const threadTitleOf = Effect.fn('background output thread title')(function* (threadId: string) {
  const kernel = yield* Kernel
  const tree = yield* kernel.invoke(threadsTree, { threadId }).pipe(Effect.option)

  return Option.match(tree, {
    onNone: () => '',
    onSome: ({ nodes }) => nodes.find(node => node.thread.id === threadId)?.thread.title.trim() ?? '',
  })
})

/**
 * Who has a row open, in this process: the row's recipient and its thread, so a later end of the same command updates the
 * row it made. Kept in memory: after a restart a row is not updated, and the command's own end is still in the thread.
 */
const openRows = processState({ key: '@notrecode/agent-runtimes/background-output#rows', make: () => new Map<string, { readonly recipient: string }>() })

/** Publishes one row state of a command, as the runtime's producer, to its recipient. */
const publish = Effect.fn('background output notice')(function* (input: {
  readonly threadId: string
  readonly recipient: string
  readonly callId: string
  readonly taskId: string
  readonly name: string
  readonly size: number
  readonly state: BackgroundOutputState
  readonly reason?: string | undefined
}): Effect.fn.Return<PublishReceipt, never, Kernel> {
  const key = backgroundOutputKey(input)
  const words = noticeOf({ ...input, threadTitle: yield* threadTitleOf(input.threadId) })
  const revision = yield* Clock.currentTimeMillis
  const receipt = yield* NotificationKinds.publish({
    kind: backgroundOutputKind,
    payload: words.payload,
    audience: { _tag: 'Participant', participant: input.recipient },
    eventId: `${key}:${revision}`.slice(0, 200),
    dedupeKey: key,
    sourceRevision: revision,
    subject: { kind: 'background-command', id: input.callId.slice(0, 200), thread: input.threadId },
    title: words.title.slice(0, 200),
    body: words.body.slice(0, 2_000),
    actions: [...words.actions],
    ...(words.urgency === undefined ? {} : { urgency: words.urgency }),
    occurredAt: revision,
  }).pipe(
    withInvocation({
      participant: agentRuntimesProducer,
      scope: { thread: input.threadId },
      correlationId: key.slice(0, 200),
    }),
    Effect.provideService(CallerGrant, undefined),
  )
  if (input.state === 'writing' && receipt._tag === 'Accepted') openRows.set(key, { recipient: input.recipient })

  return receipt
})

/** The row of a command whose output grew too large: written once, to the person the thread works for. */
const tellPerson = (input: {
  readonly threadId: string
  readonly recipient: string
  readonly callId: string
  readonly taskId: string
  readonly name: string
  readonly size: number
}) => publish({ ...input, state: 'writing' })

/** The row of a command that ended, after a stop Claude Code confirmed (`stopped`) or by itself (`ended`). Only a row made here is updated. */
const tellEnded = (input: {
  readonly threadId: string
  readonly callId: string
  readonly taskId: string
  readonly name: string
  readonly size: number
  readonly stopped: boolean
}) => {
  const key = backgroundOutputKey(input)
  const open = openRows.get(key)
  return open === undefined ? Effect.void : Effect.asVoid(publish({ ...input, recipient: open.recipient, state: input.stopped ? 'stopped' : 'ended' }))
}

/**
 * The outcome of a Stop the row offered, when it did not stop the command: the words the operation gave, or its error. A
 * stop that Claude Code confirmed is already told by the command's end line (`tellEnded`), so it is not told twice here.
 */
const tellStopFailed = (input: { readonly threadId: string; readonly callId: string; readonly reason: string; readonly state: 'ended' | 'unstopped' }) => {
  const key = backgroundOutputKey(input)
  const open = openRows.get(key)
  return open === undefined
    ? Effect.void
    : Effect.asVoid(
        publish({
          threadId: input.threadId,
          recipient: open.recipient,
          callId: input.callId,
          taskId: '',
          name: '',
          size: 0,
          state: input.state,
          reason: input.reason,
        }),
      )
}

/** The person's rows of the output guard's commands (`OutputGuard.check`'s `notices`), as the runtime writes them. */
const personNotices: PersonNotices<Kernel> = {
  told: output =>
    output.callId === undefined
      ? Effect.void
      : Effect.asVoid(
          tellPerson({
            threadId: output.owner.threadId,
            recipient: output.owner.user.id,
            callId: output.callId,
            taskId: output.taskId,
            name: output.name,
            size: output.size,
          }),
        ),
  ended: end => tellEnded({ threadId: end.owner.threadId, callId: end.callId, taskId: end.taskId, name: end.name, size: end.size, stopped: end.stopped }),
}

/**
 * The notice's parts the runtime, its output contributions and the tests use, under one namespace: `on` reads the setting,
 * `notices` is the output guard's hook, `stopFailed` tells a Stop that did not stop its command, `words` and `key` are the row's.
 */
export const BackgroundOutputNotice = {
  on: personNoticeOn,
  notices: personNotices,
  stopFailed: tellStopFailed,
  words: noticeOf,
  key: backgroundOutputKey,
}

/** The kind this runtime's producer owns: a center accepts it from this owner only (`builtin.ts`'s `notificationKinds`). */
export const backgroundOutputNotificationKinds: ReadonlyArray<{
  readonly kind: NotificationKind<unknown>
  readonly owner: { readonly id: string; readonly kind: Participant['kind']; readonly installation: string | null }
}> = [{ kind: backgroundOutputKind, owner: { ...agentRuntimesProducer, installation: null } }]
