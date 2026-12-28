import { KernelClient } from '@notrecode/web-plugin/client'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { watchOf } from '@notrecode/web-plugin/followed-watch'
import { Effect, Stream } from 'effect'
import { inboxChanges, inboxCounts } from '../contracts.ts'

/**
 * Every change to the reader's inbox, unsettled, for the live reads of the bell and the open Notifications panel
 * (`LiveRead` paces them). The slim `inbox.changes` carries no rows, so no view pays for the `inbox.watch` snapshot
 * (176 kB). A connection that is back after a drop is a change too: `inbox.changes` replays nothing, so what changed
 * meanwhile would stay unseen.
 */
export const inboxChanged = changeEvents({ watch: [watchOf(inboxChanges, { late: true })] }).pipe(
  // A counts read held for a few seconds must not outlive the change that made it old.
  Stream.tap(() => KernelClient.use(client => (client.invalidate === undefined ? Effect.void : client.invalidate({ operations: [inboxCounts.id] })))),
)
