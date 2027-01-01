import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Match, Schema } from 'effect'
import { Readiness, type ReadinessReason, backlogReady } from '../contracts.ts'

/**
 * The Ready work panel (`ui-metadata.ts`, features.json `ready-panel`): what an agent can start now, and why every other
 * item waits. It replaces `ui/ready.html` + `ui/ready.js`, a sandboxed frame that read `backlog.ready` over
 * `postMessage`: the list is an Effect UI island now, part of the page's own tree, styled by YumCSS and drawn from the
 * plugin's `./ui/ready` export.
 *
 * One read, at mount, and nothing on a timer: readiness answers this moment, and pressing the retry after a failed read
 * is the one way to ask again. A row opens the item in place — each reason on its own line, and the items it depends on
 * and its children by id — because the panel is a read and no row writes.
 */

export const ReadyMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(Readiness) },
  /** A read this page may not make, or a server that does not serve the plugin: the panel becomes its retry. */
  Failed: { message: Schema.String },
  /** A row pressed: open its item, or close it when it was the open one. */
  Clicked: { id: Schema.String },
  /** The retry after a failed read. */
  Retried: {},
})

/** `backlog.ready` over every open item: once at mount, and again only when a person presses the retry. */
export class LoadReady extends Command.Service<LoadReady>()('backlog-ready/LoadReady', {
  args: {},
  success: ReadyMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(backlogReady, {}).pipe(
          Effect.match({
            onSuccess: entries => ReadyMessage.Loaded({ entries }),
            onFailure: error => ReadyMessage.Failed({ message: `Readiness could not be read (${describeError(error)}). Press retry.` }),
          }),
        )
    }),
  )
}

/** One reason in the words the frame used, so a person who read this panel before reads the same sentence. */
export const reasonText = (reason: ReadinessReason): string => {
  return Match.valueTags(reason, {
    BlockedBy: reason => `blocked by b:${reason.item} (${reason.status})`,
    OpenChildren: reason => `${String(reason.items.length)} open ${reason.items.length === 1 ? 'child' : 'children'}`,
    Claimed: reason => `claimed by ${reason.holder.id}`,
    InProgress: reason => `in progress (${reason.status})`,
    Closed: reason => reason.status,
  })
}

/** Why an item waits, as one line: `ready` when nothing stops it, else every reason in the order the read answered. */
export const why = (entry: Readiness): string => (entry.ready ? 'ready' : entry.reasons.map(reasonText).join(' · '))

const styles = {
  item: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  // The whole row is the button: a thumb reaches it, and the keyboard reaches it from the list's first stop.
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.5,
    width: '100%',
    boxSizing: 'border-box',
    minHeight: '44px',
    paddingBlock: 1,
    paddingInline: 1.75,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  head: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.25, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  title: css.class({ overflowWrap: 'anywhere' }),
  waits: css.class({ margin: 0, color: 'warning-ink', fontSize: 'sm', overflowWrap: 'anywhere' }),
  starts: css.class({ margin: 0, color: 'success-ink', fontSize: 'sm', fontWeight: 'medium' }),
  // Under the row it belongs to: the reasons one per line, then the items it waits on and its children.
  detail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 1.75,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    backgroundColor: 'bg-raised',
    fontSize: 'sm',
  }),
  reasons: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
}

const ReadyModel = Schema.Struct({
  entries: Schema.Array(Readiness),
  /** Whether a read has answered: before that the list is neither empty nor failed, it is still being read. */
  loaded: Schema.Boolean,
  /** The item a person opened; `''` when every row is closed. */
  open: Schema.String,
  error: Schema.String,
})

type ReadyModel = typeof ReadyModel.Type

const ReadyDef = Html.component({ name: 'BacklogReady', model: ReadyModel, message: ReadyMessage, events: IslandEvents })

/** The items one row names, as `b:<id>` separated by commas: what it waits on, or its children. */
const ids = ReadyDef.fragment((h, label: string, attribute: string, list: ReadonlyArray<string>) =>
  h.p.class(styles.facts).children(
    label,
    ...list.map((id, index) =>
      h.span
        .key(`${attribute}:${id}`)
        .attr(attribute, id)
        .children(`${index === 0 ? '' : ', '}b:${id}`),
    ),
  ),
)

/** What a row opens into: every reason on its own line, the items it waits on, and its children. */
const detail = ReadyDef.fragment((h, entry: Readiness) =>
  h.div
    .attr('id', `backlog-ready-detail-${entry.id}`)
    .attr('data-ready-open', entry.id)
    .class(styles.detail)
    .children(
      entry.reasons.length === 0
        ? h.p.class(styles.facts).children('Nothing stops it: an agent can claim it now.')
        : h.ul
            .attr('aria-label', `Why b:${entry.id} waits`)
            .class(styles.reasons)
            .children(
              ...entry.reasons.map((reason, index) =>
                h.li.key(String(index)).attr('data-ready-reason', reason._tag).class(styles.facts).children(reasonText(reason)),
              ),
            ),
      entry.dependsOn.length === 0 ? [] : ids(h, 'Depends on ', 'data-ready-depends', entry.dependsOn),
      entry.children.length === 0 ? [] : ids(h, 'Children ', 'data-ready-child', entry.children),
    ),
)

export const ReadyNoDeps = ReadyDef.make({
  // One read at mount: nothing here polls, so the panel costs no timer while it is open.
  init: $ => $.set({ entries: [], loaded: false, open: '', error: '' }).run(LoadReady.make()),
  update: {
    Loaded: ($, { entries }) => $.evolve({ entries, loaded: true, error: '' }),
    Failed: ($, { message }) => $.evolve({ loaded: true, error: message }),
    // One item reads at a time: opening a row closes the one before it, and pressing the open row closes it.
    Clicked: ($, { id }) => $.evolve({ open: $.model.open === id ? '' : id }),
    Retried: $ => $.evolve({ error: '', loaded: false }).run(LoadReady.make()),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'backlog-ready')
      .attr('data-ready-panel', '')
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Ready work',
          count: model.loaded && model.error === '' ? model.entries.length : undefined,
          subtitle: 'Open backlog items, and what each one still waits on.',
        }),
        model.error === ''
          ? []
          : h.p.attr('id', 'backlog-ready-error').attr('data-ready-error', '').attr('role', 'alert').class(panelClasses.error).children(model.error),
        // A failed read knows nothing about the list: it offers the retry and draws neither rows nor an empty state.
        model.error === ''
          ? []
          : h.p.children(
              Button(h, { props: { type: 'button' }, onPress: ReadyMessage.Retried() })
                .attr('data-ready-retry', '')
                .children('Read readiness again'),
            ),
        model.loaded && model.error === '' && model.entries.length === 0
          ? h.div
              .attr('id', 'backlog-ready-empty')
              .attr('data-ready-empty', '')
              .children(PanelParts.empty(h, { icon: panelIcons.check, title: 'Nothing ready.' }))
          : model.error === '' && !model.loaded
            ? PanelParts.loading(h, { label: 'Reading what can start…', marker: 'data-ready-loading' })
            : h.ol
                .attr('id', 'backlog-ready-list')
                .attr('aria-label', 'Open items and why each waits')
                .class(panelClasses.list)
                .children(
                  ...model.entries.map(entry =>
                    h.li
                      .key(entry.id)
                      .attr('data-ready-item', entry.id)
                      .class(styles.item)
                      .children(
                        Button(h, { props: { type: 'button' }, onPress: ReadyMessage.Clicked({ id: entry.id }) })
                          .attr('data-ready-row', entry.id)
                          .attr('data-ready-status', entry.status)
                          .attr('aria-controls', `backlog-ready-detail-${entry.id}`)
                          .attr('aria-expanded', model.open === entry.id ? 'true' : 'false')
                          .class(styles.row)
                          .children(
                            h.span.class(styles.head).children(`b:${entry.id}`, ` · ${entry.status}`, ` · ${entry.priority}`),
                            h.span.class(styles.title).children(entry.title),
                            h.p
                              .attr('data-ready-why', '')
                              .class(entry.ready ? styles.starts : styles.waits)
                              .children(why(entry)),
                          ),
                        model.open === entry.id ? detail(h, entry) : [],
                      ),
                  ),
                ),
      ),
})

/** Readiness on Effect UI: every read goes through the page's own connection, as the kernel checks it. */
export const Ready = ReadyNoDeps.pipe(Component.provide([LoadReady.layer]))

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ReadyEvents = IslandEvents

export default { component: Ready, events: ReadyEvents } satisfies IslandModule
