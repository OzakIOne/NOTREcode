import { Schema } from 'effect'

/**
 * What a queued message's row asks for (DSH's queue): move it to `index` (↑, ↓, a drag, Alt+↑/↓), take it out, steer the
 * running turn with it, run it next (the paper plane: first in the queue while a turn runs, at once otherwise), put it
 * back in the composer to edit, send a `failed` one again (`Retry`), or send an `uncertain` one again once the person
 * confirms it in the page dialog (`SendAgain`: it may already have been posted), or stop the running turn that refused it
 * and send it as the next one (`StopAndSend`, DSH's steer that interrupts the running turn). The dock's row, the `page.thread.queue` command and the panel's Command share this one
 * shape, so a click and a driver run the same change.
 */
export const QueueChange = Schema.Union([
  Schema.TaggedStruct('Move', { index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  Schema.TaggedStruct('Remove', {}),
  Schema.TaggedStruct('SendNow', {}),
  Schema.TaggedStruct('RunNext', {}),
  Schema.TaggedStruct('Edit', {}),
  Schema.TaggedStruct('Retry', {}),
  Schema.TaggedStruct('SendAgain', {}),
  Schema.TaggedStruct('StopAndSend', { runId: Schema.String }),
  Schema.TaggedStruct('Transfer', { toThreadId: Schema.String }),
])
export type QueueChange = typeof QueueChange.Type

/** The queue follows the active turn and local edits. Waiting for approval within that turn does
 * not change its hold. A refill wait or failure does (heldBehind in the agent loop). */
export const queueVersion = (view: { readonly queued: number; readonly busy: boolean; readonly runId: string }, edits: number, state: string) => {
  const phase = view.busy && state === 'waitingApproval' ? 'running' : state
  // An idle thread can replay its last successful turn without changing the queue.
  const turn = !view.busy && (phase === 'queued' || phase === 'running' || phase === 'completed') ? '' : phase
  return `${view.queued}:${edits}:${view.busy ? view.runId : 'idle'}:${turn}`
}

/** Whether a change sends the message now: its row says so at once, and says why when it did not go. */
export const sendsQueued = (change: QueueChange, busy: boolean): boolean =>
  change._tag === 'SendNow' || change._tag === 'Retry' || change._tag === 'StopAndSend' || (change._tag === 'RunNext' && !busy)
