import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '@notrecode/web-plugin/design'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { describeError } from '@notrecode/web-plugin/errors'
import { PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Layer, Schema } from 'effect'
import { type ChangeKind, forkFetch, forkPreview, ForkStatus, forkStatus, forkSync, SyncDone, SyncPreview, type UpstreamRevision } from '../contracts.ts'

/**
 * Settings › General › Fork (owner round 26; GitHub's Sync fork box, "This branch is N commits ahead of, M commits
 * behind upstream:main" with Compare and Update branch; the Update NOTREcode panel's facts and hand commands). What the
 * checkout is and follows, why a sync is due, upstream's changelog since the fork and upstream met, and three presses:
 * Fetch upstream, Preview sync (the files that would conflict, the commands it runs) and Sync…, which asks first and only
 * runs once a preview found nothing in its way. It reads once at mount; only a press fetches or syncs.
 */

export const ForkCardMessage = UiSchema.TaggedEnum({
  Loaded: { status: ForkStatus },
  Failed: { message: Schema.String },
  ClickedFetch: {},
  ClickedPreview: {},
  Previewed: { preview: SyncPreview },
  ClickedSync: {},
  ConfirmedSync: {},
  CancelledSync: {},
  Synced: { done: SyncDone },
})

type Message = typeof ForkCardMessage.Type

const failed = (error: unknown) => Effect.succeed(ForkCardMessage.Failed({ message: describeError(error) }))

export class LoadFork extends Command.Service<LoadFork>()('fork-card/Load', { args: {}, success: ForkCardMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(forkStatus, {}).pipe(
          Effect.map(status => ForkCardMessage.Loaded({ status })),
          Effect.catch(failed),
        )
    }),
  )
}

export class FetchUpstream extends Command.Service<FetchUpstream>()('fork-card/Fetch', { args: {}, success: ForkCardMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(forkFetch, {}).pipe(
          Effect.map(status => ForkCardMessage.Loaded({ status })),
          Effect.catch(failed),
        )
    }),
  )
}

export class PreviewSync extends Command.Service<PreviewSync>()('fork-card/Preview', { args: {}, success: ForkCardMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(forkPreview, {}).pipe(
          Effect.map(preview => ForkCardMessage.Previewed({ preview })),
          Effect.catch(failed),
        )
    }),
  )
}

/** Sync… asks in the page dialog: it moves the checkout the server runs from. */
export class AskSync extends Command.Service<AskSync>()('fork-card/Ask', {
  args: { behind: Schema.Int, onto: Schema.String, method: Schema.String },
  success: ForkCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return (input: { readonly behind: number; readonly onto: string; readonly method: string }) =>
        askPerson<Message>(dialogs, {
          plugin: 'fork-sync',
          title: `Sync the fork with ${TextKit.plural({ count: input.behind, one: 'upstream revision' })}?`,
          body: `${input.method === 'rebase' ? 'Rebases the working copy' : 'Merges'} onto ${input.onto}. Nothing is pushed and the server does not restart.`,
          confirmLabel: 'Sync',
          tone: 'primary',
          yes: ForkCardMessage.ConfirmedSync(),
          no: ForkCardMessage.CancelledSync(),
          busy: message => ForkCardMessage.Failed({ message }),
        })
    }),
  )
}

export class RunSync extends Command.Service<RunSync>()('fork-card/Sync', { args: {}, success: ForkCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(forkSync, { confirm: true }).pipe(
          Effect.map(done => ForkCardMessage.Synced({ done })),
          Effect.catch(failed),
        )
    }),
  )
}

const kindWords = { fork: 'Fork of upstream', clone: 'Clone of upstream', local: 'Local checkout', none: 'Not a checkout' } satisfies Record<
  ForkStatus['kind'],
  string
>

/** The changelog's sections, in the order a person reads them: what to sync for first. */
const sections: ReadonlyArray<readonly [ChangeKind, string]> = [
  ['security', 'Security'],
  ['feat', 'Features'],
  ['fix', 'Fixes'],
  ['perf', 'Performance'],
  ['other', 'Other'],
]

/** How many revisions a section lists before "and N more". */
const shown = 8

const styles = {
  box: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 1 }),
  badge: css.class({
    flex: 'none',
    paddingInline: 0.75,
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'xs',
    lineHeight: 'normal',
  }),
  headline: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', fontVariantNumeric: 'tabular-nums' }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  due: css.class({
    margin: 0,
    paddingBlock: 0.75,
    paddingInline: 1,
    borderRadius: 'md',
    backgroundColor: 'warning-subtle',
    color: 'fg',
    fontSize: 'sm',
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  heading: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg-muted' }),
  list: css.class({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  row: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    minWidth: 0,
    minHeight: '28px',
    paddingBlock: 0.5,
    paddingInline: 1,
    fontSize: 'sm',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  id: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted' }),
  subject: css.class({ flex: '1 1 auto', minWidth: 0 }),
  releases: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  code: css.class({
    margin: 0,
    padding: 1,
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    fontFamily: 'mono',
    fontSize: 'xs',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  conflict: css.class({ color: 'danger-ink' }),
}

const ForkCardModel = Schema.Struct({
  status: Schema.NullOr(ForkStatus),
  preview: Schema.NullOr(SyncPreview),
  done: Schema.NullOr(SyncDone),
  busy: Schema.Literals(['', 'read', 'fetch', 'preview', 'sync']),
  error: Schema.String,
})
type ForkCardModel = typeof ForkCardModel.Type

const ForkCardDef = Html.component({ name: 'ForkCard', model: ForkCardModel, message: ForkCardMessage, events: IslandEvents })

const headline = (status: ForkStatus) => {
  const tracking = `${status.upstream.remote}/${status.upstream.branch}`
  if (!status.fetched) return `Not compared with ${tracking} yet`
  if (status.behind === 0 && status.ahead === 0) return `Up to date with ${tracking}`
  return `${TextKit.plural({ count: status.ahead, one: 'revision' })} ahead of, ${status.behind} behind ${tracking}`
}

const revisionRow = ForkCardDef.fragment((h, _model: ForkCardModel, revision: UpstreamRevision) =>
  h.li
    .key(revision.commit)
    .class(styles.row)
    .attr('data-fork-change', revision.kind)
    .children(
      h.span.class(styles.id).children(revision.short),
      h.span.class(classes(styles.subject, truncate)).attr('data-tip', revision.subject).attr('data-tip-when', 'cut').children(revision.subject),
    ),
)

export const ForkCardNoDeps = ForkCardDef.make({
  init: $ => $.set({ status: null, preview: null, done: null, busy: 'read', error: '' }).run(LoadFork.make()),
  update: {
    Loaded: ($, { status }) => $.evolve({ status, busy: '', error: '', preview: null }),
    Failed: ($, { message }) => $.evolve({ busy: '', error: message }),
    ClickedFetch: $ => $.evolve({ busy: 'fetch', error: '', done: null }).run(FetchUpstream.make()),
    ClickedPreview: $ => $.evolve({ busy: 'preview', error: '', done: null }).run(PreviewSync.make()),
    Previewed: ($, { preview }) => $.evolve({ preview, busy: '' }),
    ClickedSync: $ => {
      const { status, preview } = $.model
      if (status === null || preview === null || preview.blocked !== null) return $.evolve({})
      return $.evolve({ busy: 'sync', error: '' }).run(
        AskSync.make({ behind: preview.behind, onto: `${status.upstream.remote}/${status.upstream.branch}`, method: preview.method }),
      )
    },
    ConfirmedSync: $ => $.run(RunSync.make()),
    CancelledSync: $ => $.evolve({ busy: '' }),
    Synced: ($, { done }) => $.evolve({ done, status: done.status, preview: null, busy: '' }),
  },
  view: (h, model) => {
    const status = model.status
    const busy = model.busy !== ''
    const error = model.error === '' ? [] : h.p.class(inlineError).attr('role', 'alert').attr('data-fork', 'error').children(model.error)
    if (status === null)
      return h.section
        .class(settingsPanel)
        .attr('id', 'fork-sync')
        .attr('aria-busy', String(model.busy === 'read'))
        .children(
          error,
          model.busy === 'read' ? PanelParts.loading(h, { label: 'Reading the checkout…', rows: 2, marker: 'data-fork-sync-loading' }) : [],
        )
    const changelog = sections.flatMap(([kind, title]) => {
      const rows = status.changes.filter(change => change.kind === kind)
      if (rows.length === 0) return []
      return [
        h.div
          .attr('data-fork-section', kind)
          .children(
            h.h4.class(styles.heading).children(`${title} · ${rows.length}`),
            h.ul.class(styles.list).children(...rows.slice(0, shown).map(row => revisionRow(h, model, row))),
            rows.length > shown ? h.p.class(settingsNote).children(`and ${rows.length - shown} more`) : [],
          ),
      ]
    })
    const preview = model.preview
    return h.section
      .class(settingsPanel)
      .attr('id', 'fork-sync')
      .attr('aria-busy', String(busy))
      .children(
        h.div
          .class(styles.box)
          .attr('data-fork-kind', status.kind)
          .children(
            h.div
              .class(styles.head)
              .children(
                h.span.class(styles.badge).attr('data-fork', 'kind').children(kindWords[status.kind]),
                status.checkout === null
                  ? []
                  : h.span
                      .class(classes(styles.facts, styles.mono))
                      .children(
                        `${status.checkout.directory} · ${status.checkout.vcs} · ${status.checkout.head}${status.base === null ? '' : ` · since ${status.base}`}`,
                      ),
              ),
            h.p
              .class(styles.headline)
              .attr('data-fork', 'headline')
              .attr('role', 'status')
              .children(status.kind === 'none' ? kindWords.none : headline(status)),
            status.remotes.length === 0 ? [] : h.p.class(styles.facts).children(status.remotes.map(remote => `${remote.name} ${remote.url}`).join(' · ')),
            status.next === null ? [] : h.p.class(settingsNote).attr('data-fork', 'next').children(status.next),
            status.due
              ? h.p
                  .class(styles.due)
                  .attr('data-fork', 'due')
                  .children(`Sync suggested: ${status.reasons.map(reason => reason.text).join(' · ')}`)
              : [],
            status.kind === 'none'
              ? []
              : h.div.class(styles.actions).children(
                  Button(h, { props: { type: 'button', disabled: busy }, onPress: ForkCardMessage.ClickedFetch() })
                    .attr('data-fork-action', 'fetch')
                    .class(buttonClasses.secondarySm)
                    .children(model.busy === 'fetch' ? 'Fetching…' : 'Fetch upstream'),
                  Button(h, { props: { type: 'button', disabled: busy || !status.fetched || status.behind === 0 }, onPress: ForkCardMessage.ClickedPreview() })
                    .attr('data-fork-action', 'preview')
                    .class(buttonClasses.secondarySm)
                    .children(model.busy === 'preview' ? 'Previewing…' : 'Preview sync'),
                  Button(h, {
                    props: { type: 'button', disabled: busy || preview === null || preview.blocked !== null },
                    onPress: ForkCardMessage.ClickedSync(),
                  })
                    .attr('data-fork-action', 'sync')
                    .class(buttonClasses.primarySm)
                    .children(model.busy === 'sync' ? 'Syncing…' : 'Sync…'),
                ),
            error,
          ),
        preview === null
          ? []
          : h.div
              .class(styles.box)
              .attr('data-fork', 'preview')
              .children(
                h.p
                  .class(styles.headline)
                  .children(
                    `${preview.method === 'rebase' ? 'Rebase' : preview.method === 'fast-forward' ? 'Fast-forward' : 'Merge'} · ${TextKit.plural({ count: preview.files, one: 'file' })} changed upstream${preview.installs ? ' · dependencies change' : ''}`,
                  ),
                preview.conflicts.length === 0
                  ? h.p.class(settingsNote).children('No conflicts.')
                  : h.ul
                      .class(styles.list)
                      .attr('data-fork', 'conflicts')
                      .attr('aria-label', 'Conflicts')
                      .children(...preview.conflicts.map(file => h.li.key(file).class(classes(styles.row, styles.conflict)).children(file))),
                preview.blocked === null ? [] : h.p.class(settingsNote).attr('data-fork', 'blocked').children(preview.blocked),
                preview.plan.length === 0 ? [] : h.pre.class(styles.code).children(preview.plan.join('\n')),
              ),
        model.done === null
          ? []
          : h.div
              .class(styles.box)
              .attr('data-fork', 'done')
              .attr('role', 'status')
              .children(
                h.p.class(styles.headline).children(`Synced ${model.done.from} → ${model.done.to}`),
                h.p.class(settingsNote).children('Restart NOTREcode to run the new code:'),
                h.pre.class(styles.code).children(model.done.next.join('\n')),
              ),
        status.releases.length === 0
          ? []
          : h.div.children(
              h.h4.class(styles.heading).children('Releases since the fork'),
              h.ul
                .class(styles.releases)
                .attr('data-fork', 'releases')
                .children(...status.releases.map(tag => h.li.key(tag).class(styles.badge).children(tag))),
            ),
        ...changelog,
        status.commands.length === 0
          ? []
          : h.details.children(h.summary.class(styles.facts).children('Sync by hand'), h.pre.class(styles.code).children(status.commands.join('\n'))),
      )
  },
})

export const ForkCard = ForkCardNoDeps.pipe(
  Component.provide([LoadFork.layer, FetchUpstream.layer, PreviewSync.layer, RunSync.layer, AskSync.layer.pipe(Layer.provide(PageDialog.layer))]),
)

export default { component: ForkCard, events: IslandEvents } satisfies IslandModule
