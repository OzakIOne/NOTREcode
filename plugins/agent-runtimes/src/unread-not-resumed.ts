import { unreadNoticeKind } from '@notrecode/agent-runtime-contracts/ids'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { AskedAddress } from '@notrecode/runtime-contracts/asked-address'
import { UnreadMail } from './unread-mail.ts'
import { OperationDenied } from '@notrecode/kernel/errors'
import { drainGateContribution } from '@notrecode/runtime-contracts/serve-restart'
import { type Message, messagesList, messagesSend, ThreadNotFound } from '@notrecode/threads/contracts'
import { Cause, Effect, Schema } from 'effect'

/**
 * Why the turn reading a thread's unread input did not start, or null when this server has nothing to try again: the old
 * server handed its port to a successor, which starts that turn itself, or the thread was deleted.
 */
export const unreadRefusal = (cause: Cause.Cause<unknown>): string | null => {
  const error = Cause.squash(cause)
  if (error instanceof ThreadNotFound) return null
  if (!(error instanceof OperationDenied)) return String(error)

  return error.by === drainGateContribution ? null : `${error.by}: ${error.reason}`
}

/** Logs that the turn reading a thread's unread input did not start. */
export const unreadNotResumed = (options: { readonly threadId: string; readonly cause: Cause.Cause<unknown> }) =>
  Effect.suspend(() => {
    if (unreadRefusal(options.cause) === null) return Effect.void
    const error = Cause.squash(options.cause)
    const refusal = error instanceof OperationDenied ? { refusedBy: error.by, reason: error.reason } : {}
    return Effect.logWarning('input a turn never read could not be started; it is tried again until a turn reads it', {
      threadId: options.threadId,
      ...refusal,
      cause: options.cause,
    }).pipe(
      // Both servers write serve.log during a handover, so only the pid tells the draining one from its successor.
      Effect.annotateLogs({ pid: process.pid }),
    )
  })

const Mail = Schema.Struct({
  thread: Schema.NullOr(Schema.String),
  fromThread: Schema.NullOr(Schema.String),
  messageId: Schema.NullOr(Schema.String),
  id: Schema.String,
})

const decodePart = Schema.decodeUnknownOption(Schema.Struct({ mailId: Schema.String, wake: Schema.Boolean }))
const decodeMail = Schema.decodeUnknownEffect(Schema.Array(Mail))

export class WaitingMail {
  static readonly notify = (recipient: string, waking: ReadonlyArray<Message>, reason: 'spent' | 'failed') =>
    Effect.gen(function* () {
      // The wake flag lives on the extension, not on the delivery record. Look up only pending ids,
      // newest first, so unrelated traffic cannot push them out of a mailbox page.
      const pending = new Map<string, string>()
      for (const message of waking.toSorted((a, b) => b.seq - a.seq)) {
        if (!UnreadMail.isMail(message)) continue
        for (const part of message.parts) {
          if (part._tag !== 'Extension' || part.kind !== 'agent-mail') continue
          const data = decodePart(part.data)
          if (data._tag === 'Some' && data.value.wake) pending.set(data.value.mailId, message.id)
        }
      }
      if (pending.size === 0) return
      const kernel = yield* Kernel
      const invocation = yield* CurrentInvocation
      const senders = new Map<string, string>()
      const ids = [...pending.keys()]
      for (let offset = 0; offset < ids.length; offset += 100) {
        const rows = yield* kernel
          .invokeEncoded('agents.read', { ids: ids.slice(offset, offset + 100) })
          .pipe(withInvocation({ ...invocation, scope: { ...invocation.scope, thread: recipient } }), Effect.flatMap(decodeMail))
        for (const row of rows) {
          const { fromThread, messageId } = row
          if (row.thread !== recipient || fromThread === null || fromThread === recipient || senders.has(fromThread)) continue
          if (messageId !== null && pending.get(row.id) === messageId) senders.set(fromThread, messageId)
        }
      }
      for (const [thread, id] of senders) {
        const correlationId = `unread-mail:${id}`
        yield* Effect.gen(function* () {
          const said = yield* kernel.invoke(messagesList, { thread, correlationId, limit: 1 })
          if (said.messages.length > 0) return
          const why = reason === 'spent' ? 'no account has room' : 'the turn could not start'
          const text = `Your message to thread:${recipient} is still unread because ${why}. The thread will retry automatically. You can check its account settings now.`
          yield* kernel
            .invoke(messagesSend, {
              thread,
              parts: [
                { _tag: 'Text', text },
                { _tag: 'Extension', kind: unreadNoticeKind, data: { reason } },
              ],
            })
            .pipe(
              AskedAddress.ownRow(messagesSend.id, thread),
              withInvocation({
                participant: { id: 'agent:runtime', kind: 'agent', onBehalfOf: invocation.participant },
                scope: { thread },
                correlationId,
              }),
            )
        }).pipe(Effect.catchCause(() => Effect.logDebug('could not notify the sender of waiting mail', { thread })))
      }
    }).pipe(Effect.catchCause(() => Effect.logDebug('could not look up senders of waiting mail', { recipient })))
}
