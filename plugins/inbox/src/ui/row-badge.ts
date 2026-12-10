import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema, Stream } from 'effect'
import { InboxEvent, inboxMarkRead } from '../contracts.ts'
import { threadInbox } from './inbox-feed.ts'

/**
 * DSH's "2 notified" on a thread row: the reader's unread inbox rows about that thread, live (`inbox.watch`). A slot item
 * of `thread.row.badges`, which the thread list draws on each row with `{ threadId, inPanel, selected }`.
 *
 * A thread open in a panel is being read, so it wears no badge (`inPanel`). The thread the person picked in the list
 * (`selected`) reads its rows: the ones it holds when picked and every one that arrives while it stays picked, through
 * `inbox.markRead`, so every other client's badge clears too.
 */

/** What the host handed this row (text, `'true'` or `'false'`): its thread, and whether it is open or picked. */
const RowParams = Schema.Struct({ threadId: Schema.String, inPanel: Schema.Boolean, selected: Schema.Boolean })
type RowParams = typeof RowParams.Type

export const RowBadgeMessage = UiSchema.TaggedEnum({
  Configured: { params: RowParams },
  Received: { event: InboxEvent },
  MarkedRead: {},
  Failed: { message: Schema.String },
})

/** The row's own params, read once: a host that redraws a row with other params mounts another badge. */
export class Configure extends Command.Service<Configure>()('inbox-row-badge/Configure', { args: {}, success: RowBadgeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () =>
        Effect.succeed(
          RowBadgeMessage.Configured({
            params: { threadId: params.threadId ?? '', inPanel: params.inPanel === 'true', selected: params.selected === 'true' },
          }),
        )
    }),
  )
}

/** Reads the rows the picked thread holds: `inbox.markRead`, the same call `mao inbox read` makes. */
export class MarkRead extends Command.Service<MarkRead>()('inbox-row-badge/MarkRead', {
  args: { ids: Schema.NonEmptyArray(Schema.String) },
  success: RowBadgeMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ ids }) =>
        client.invoke(inboxMarkRead, { ids }).pipe(
          Effect.match({
            onSuccess: () => RowBadgeMessage.MarkedRead(),
            onFailure: error => RowBadgeMessage.Failed({ message: `Could not mark these notices read (${describeError(error)}); open the inbox to retry.` }),
          }),
        )
    }),
  )
}

/**
 * A row still worth a count: unread and not settled. An ask answered anywhere is resolved while its row stays unread,
 * and a "1" on a thread that no longer waits reads as a question still open (council round 5, codex-ask13).
 */
const counts = (item: { readonly status: string; readonly resolvedAt?: number | null | undefined }) =>
  item.status === 'unread' && (item.resolvedAt === undefined || item.resolvedAt === null)

/** Applies one `inbox.watch` element to the row's unread ids: a snapshot replaces them, deltas add or drop one. */
const applied = (ids: ReadonlyArray<string>, event: InboxEvent): ReadonlyArray<string> => {
  if (event._tag === 'Snapshot') return event.items.flatMap(item => (counts(item) ? [item.id] : []))
  const id = event._tag === 'Removed' ? event.id : event.item.id
  const rest = ids.filter(known => known !== id)
  return event._tag === 'Upserted' && counts(event.item) ? [...rest, id] : rest
}

const watch = (threadId: string) =>
  threadInbox(threadId).pipe(
    Stream.map(event => RowBadgeMessage.Received({ event })),
    Stream.catch(error => Stream.make(RowBadgeMessage.Failed({ message: `Notices unavailable (${describeError(error)}).` }))),
  )

const styles = {
  /** A quiet count beside the row's title: the title keeps the row's width, the words live in the label and tooltip. */
  badge: css.class({
    flex: 'none',
    boxSizing: 'border-box',
    minWidth: '18px',
    paddingInline: 0.75,
    borderRadius: 'full',
    textAlign: 'center',
    backgroundColor: 'bg-hover',
    color: 'fg',
    fontSize: 'xs',
    fontWeight: 'medium',
    lineHeight: 'snug',
    whiteSpace: 'nowrap',
  }),
}

const Model = Schema.Struct({ params: Schema.NullOr(RowParams), ids: Schema.Array(Schema.String), error: Schema.String })

const Def = Html.component({ name: 'InboxRowBadge', model: Model, message: RowBadgeMessage, events: IslandEvents })

export const RowBadgeNoDeps = Def.make({
  init: $ => $.set({ params: null, ids: [], error: '' }).run(Configure.make()),
  subscriptions: $ => {
    const threadId = $.model.params?.threadId ?? ''
    return threadId === '' ? [] : [Subscription.make('inbox', threadId, watch)]
  },
  update: {
    Configured: ($, { params }) => $.evolve({ params }),
    Received: ($, { event }) => {
      const ids = [...applied($.model.ids, event)]
      const before = new Set($.model.ids)
      // Only rows new to this badge: one already asked for is read once its removal arrives.
      const [first, ...rest] = $.model.params?.selected === true ? ids.filter(id => !before.has(id)) : []
      return first === undefined ? $.evolve({ ids }) : $.evolve({ ids }).run(MarkRead.make({ ids: [first, ...rest] }))
    },
    MarkedRead: $ => $.evolve({ error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const count = model.ids.length
    if (count === 0 || model.params === null || model.params.inPanel) return h.span.attr('hidden', '')
    return h.span
      .attr('data-part', 'unread')
      .attr('aria-label', `${count} unread`)
      .attr('data-tip', model.error === '' ? `${count} unread notices about this thread` : model.error)
      .class(styles.badge)
      .children(count > 99 ? '99+' : String(count))
  },
})

/** The badge on Effect UI: each row reads its own params and its own thread's rows (`local`). */
export const RowBadge = RowBadgeNoDeps.pipe(Component.provide([Configure.layer, MarkRead.layer], { local: true }))

export default { component: RowBadge, events: IslandEvents } satisfies IslandModule
