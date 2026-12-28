import type { DialogHost } from '@notrecode/ui-control/dialog'
import { Effect, Match, Option, Predicate, Schema } from 'effect'
import type { Pending } from './attachments.ts'
import { agentReads, type QueuedAttachment } from '@notrecode/web-plugin/agent-reads'
import { describeError } from '@notrecode/web-plugin/errors'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { viewer } from '@notrecode/web-plugin/viewer'
import type { QueueChange } from './queue-change.ts'
import { QuoteFiles } from '../quote-files.ts'
import { restoredFiles } from './paste-restore.ts'

/** A refusal's words and recovery, as every kernel error carries them. */
const Refusal = Schema.Struct({ message: Schema.String, hint: Schema.String })
const refused = Schema.decodeUnknownOption(Refusal)

/** A refused dialog's one line: its words and its recovery, in the page's own `message: hint.` shape. */
const failureText = (error: unknown): string =>
  // A refused input's own words are the Schema's, for whoever writes the call: the page has plain ones.
  Predicate.isTagged(error, 'InvalidInput')
    ? describeError(error)
    : Option.match(refused(error), { onNone: () => describeError(error), onSome: value => `${value.message}: ${value.hint}.` })

/** What an edit took out of the queue, for the composer: its words, its files and the place it goes back to. */
interface Edited {
  readonly text: string
  readonly files: ReadonlyArray<Pending>
  readonly place: number | null
}

/** What a send did: whether the message went, and which posted message the running turn holds when it joined one. */
interface Sent {
  readonly sent: boolean
  readonly posted: string | null
}

/** A change's answer: why it was refused (`''` when it was not), what an edit took out, and what a send did. */
interface Changed {
  readonly error: string
  readonly edited: Edited | null
  readonly sent: Sent | null
}

/**
 * A queued message's stored files, read back as the composer holds a pasted one (owner 2026-12-12: an edit lost its
 * picture). Only files not already returned to a draft need their bytes read back.
 */
const filesOf = (client: KernelClient['Service'], parts: ReadonlyArray<QueuedAttachment>): Effect.Effect<ReadonlyArray<Pending>> =>
  Effect.map(
    restoredFiles(client, {
      files: parts.map(part => ({
        uri: part.uri,
        name: part.name ?? '',
        mediaType: part.mediaType,
        size: part.size ?? 0,
        ...(part.imageRef === undefined ? {} : { imageRef: part.imageRef }),
      })),
    }),
    read => read.items,
  )

/**
 * One queued message's change through `agent.queue.*`, loaded with the first change (the panel's `ChangeQueue` imports
 * it): Move, Remove, Send now (a steer of the running turn), Run next (first in line while a turn runs, sent at once
 * otherwise), Edit (taken out of the queue, its text answered for the composer), Retry (a failed one sent now) and Send
 * again (an uncertain one, sent only after the person confirms in the page dialog: it may already be in the thread). A
 * refusal is answered as words.
 */
const runQueueChange = (
  client: KernelClient['Service'],
  dialogs: DialogHost,
  input: { readonly threadId: string; readonly id: string; readonly change: QueueChange; readonly busy: boolean },
): Effect.Effect<Changed> => {
  const target = { threadId: input.threadId, id: input.id }
  const done: Changed = { error: '', edited: null, sent: null }
  const send = Effect.map(agentReads.of().queue.send(client, target), ({ sent }): Changed => ({
    ...done,
    sent: { sent: sent !== null, posted: sent?.messageId ?? null },
  }))
  const take = (action: 'Edit' | 'Remove') =>
    Effect.flatMap(agentReads.of().queue.remove(client, target), ({ removed, restoredQuotes, place }) => {
      if (removed === null) return Effect.succeed(done)
      const parts = QuoteFiles.queued(removed.attachments, restoredQuotes, action)
      if (action === 'Remove' && parts.length === 0) return Effect.succeed(done)
      return Effect.map(
        filesOf(
          client,
          parts.filter((part): part is QueuedAttachment => part._tag === 'AttachmentRef'),
        ),
        (files): Changed => ({
          ...done,
          edited: action === 'Edit' ? { text: removed.text, files, place } : { text: '', files, place: null },
        }),
      )
    })
  const change = input.change
  const run: Effect.Effect<Changed, unknown> = Match.valueTags(change, {
    Move: change => Effect.as(agentReads.of().queue.move(client, { ...target, index: change.index }), done),
    Remove: () => take('Remove'),
    SendNow: () => send,
    RunNext: () => (input.busy ? Effect.as(agentReads.of().queue.move(client, { ...target, index: 0 }), done) : send),
    Edit: () => take('Edit'),
    Retry: () => send,
    // The person asked to stop it: a turn that hung never reaches the boundary a plain stop waits for, so it is forced. A
    // guest may not force a stop, so theirs is a plain one.
    StopAndSend: change => Effect.andThen(agentReads.of().interrupt(client, { runId: change.runId, force: !viewer.guest() }), send),
    Transfer: change => Effect.as(agentReads.of().queue.transfer(client, { ...target, toThreadId: change.toThreadId }), done),
    SendAgain: () =>
      dialogs
        .confirm({
          plugin: 'agent-loop',
          title: 'Send this message again?',
          body: 'The server stopped after it was posted, so the agent may already have it. Check the thread first.',
          confirmLabel: 'Send again',
          tone: 'primary',
        })
        .pipe(
          Effect.flatMap(confirmed => (confirmed ? send : Effect.succeed(done))),
          Effect.catch(busy => Effect.succeed({ ...done, error: failureText(busy) })),
        ),
  })
  return run.pipe(Effect.catch(error => Effect.succeed({ ...done, error: describeError(error) })))
}

/** Pauses or resumes a thread's queue through `agent.queue.pause` / `agent.queue.resume`; a refusal is answered as words. */
const runQueuePause = (client: KernelClient['Service'], input: { readonly threadId: string; readonly paused: boolean }): Effect.Effect<Changed> =>
  (input.paused ? agentReads.of().queue.pause(client, { threadId: input.threadId }) : agentReads.of().queue.resume(client, { threadId: input.threadId })).pipe(
    Effect.as<Changed>({ error: '', edited: null, sent: null }),
    Effect.catch(error => Effect.succeed({ error: describeError(error), edited: null, sent: null })),
  )

/** What sending the whole queue did, for the page: the rows that went and the posted message a running turn holds for each. */
interface SentAll {
  readonly sent: ReadonlyArray<{ readonly id: string; readonly posted: string | null }>
  readonly stopped: { readonly id: string; readonly reason: string } | null
  readonly error: string
}

/** The whole queue sent in one call (`agent.queue.sendAll`), so its order and "each once" are the server's; a refusal is answered as words. */
const sendWholeQueue = (client: KernelClient['Service'], threadId: string, mode?: 'next' | 'split'): Effect.Effect<SentAll> =>
  agentReads
    .of()
    .queue.sendAll(client, { threadId, ...(mode ? { mode } : {}) })
    .pipe(
      Effect.map(({ sent, stopped }): SentAll => ({
        sent: sent.map(one => ({ id: one.id, posted: one.messageId ?? null })),
        stopped: stopped === null ? null : { id: stopped.id, reason: `${stopped.reason}: ${stopped.hint}` },
        error: '',
      })),
      Effect.catch(error => Effect.succeed<SentAll>({ sent: [], stopped: null, error: describeError(error) })),
    )

/** The queue's calls the panel and the composer run: one change, pause or resume, and sending the whole queue. */
export class QueueChanges {
  static readonly run = runQueueChange
  static readonly pause = runQueuePause
  static readonly sendAll = sendWholeQueue
}
