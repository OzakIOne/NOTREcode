import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { truncate } from '@maocode/web-plugin/design'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { Clock, Effect, Layer, Schema } from 'effect'
import { UpdateApplied, UpdateStatus } from '../contracts.ts'
import { UpdateCalls } from './update-calls.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * Update maocode (owner round 9, ported from dshfiles' Settings › Update DSH): the revisions the checkout maocode runs
 * from is behind its remote branch (`installation.updates`), Check for updates (`installation.fetchUpdates`, a person's
 * press), and Update… (`installation.update`, after the page dialog's confirmation). Nothing restarts or is pushed by
 * itself: once updated, the panel names the install and restart that finish the update.
 */

export const UpdateMessage = UiSchema.TaggedEnum({
  /** `now` is the clock at the answer, so "fetched 3 h ago" reads against the same moment in every render. */
  Loaded: { status: UpdateStatus, now: Schema.Int },
  Failed: { message: Schema.String },
  ClickedCheck: {},
  ClickedUpdate: {},
  ConfirmedUpdate: {},
  CancelledUpdate: {},
  Applied: { applied: UpdateApplied, now: Schema.Int },
})

type Message = typeof UpdateMessage.Type

const answer = (status: UpdateStatus) => Effect.map(Clock.currentTimeMillis, now => UpdateMessage.Loaded({ status, now }))

/** `installation.updates`: what the checkout is behind, as last fetched. */
export class LoadStatus extends Command.Service<LoadStatus>()('update-island/LoadStatus', {
  args: {},
  success: UpdateMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        UpdateCalls.read(client).pipe(
          Effect.flatMap(answer),
          Effect.catch(error => Effect.succeed(UpdateMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** `installation.fetchUpdates`: only a person's press fetches. */
export class FetchUpdates extends Command.Service<FetchUpdates>()('update-island/FetchUpdates', {
  args: {},
  success: UpdateMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        UpdateCalls.check(client).pipe(
          Effect.flatMap(answer),
          Effect.catch(error => Effect.succeed(UpdateMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** Update asks first, in the page dialog: it moves the checkout the server runs from. */
export class AskUpdate extends Command.Service<AskUpdate>()('update-island/AskUpdate', {
  args: { behind: Schema.Int, branch: Schema.String },
  success: UpdateMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ behind, branch }: { readonly behind: number; readonly branch: string }) =>
        UpdateCalls.ask<Message>(dialogs, {
          behind,
          branch,
          yes: UpdateMessage.ConfirmedUpdate(),
          no: UpdateMessage.CancelledUpdate(),
          busy: message => UpdateMessage.Failed({ message }),
        })
    }),
  )
}

/** `installation.update`: the fast-forward the person confirmed. */
export class ApplyUpdate extends Command.Service<ApplyUpdate>()('update-island/ApplyUpdate', {
  args: {},
  success: UpdateMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        UpdateCalls.apply(client).pipe(
          Effect.flatMap(applied => Effect.map(Clock.currentTimeMillis, now => UpdateMessage.Applied({ applied, now }))),
          Effect.catch(error => Effect.succeed(UpdateMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

const styles = {
  // The dock draws a panel edge to edge: the panel keeps its own margin.
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  head: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  headline: css.class({ flex: '1 1 16rem', minWidth: 0, margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  done: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  facts: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    gap: 0.75,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    color: 'fg-muted',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
  }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  heading: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  list: css.class({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    maxHeight: '256px',
    overflowY: 'auto',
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
    paddingBlock: 0.5,
    paddingInline: 1,
    fontSize: 'xs',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  id: css.class({ flex: 'none', fontFamily: 'mono', color: 'fg-muted' }),
  subject: css.class({ flex: '1 1 auto', minWidth: 0 }),
  author: css.class({ flex: 'none', color: 'fg-muted', phone: { display: 'none' } }),
  // A pair list like DSH's update card; a sidebar-wide pane stacks each pair, or the label column leaves the value 18 ch.
  impact: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    columnGap: 1.5,
    rowGap: 0.25,
    margin: 0,
    fontSize: 'xs',
    paneTight: { gridTemplateColumns: 'minmax(0, 1fr)', columnGap: 0, rowGap: 0 },
  }),
  term: css.class({ color: 'fg-muted' }),
  value: css.class({ margin: 0, minWidth: 0, overflowWrap: 'anywhere' }),
  hand: css.class({ fontSize: 'xs', '& > summary': { cursor: 'pointer', color: 'fg-muted' } }),
  commands: css.class({
    marginTop: 0.5,
    marginBottom: 0,
    padding: 1,
    overflowX: 'auto',
    borderRadius: 'md',
    backgroundColor: 'bg-sidebar',
    fontFamily: 'mono',
    fontSize: 'xs',
  }),
}

const UpdateModel = Schema.Struct({
  status: Schema.NullOr(UpdateStatus),
  now: Schema.Int,
  /** What the panel is waiting on: `''` at rest. */
  busy: Schema.Literals(['', 'read', 'fetch', 'apply']),
  error: Schema.String,
  applied: Schema.NullOr(UpdateApplied),
})

type UpdateModel = typeof UpdateModel.Type

const UpdateDef = Html.component({ name: 'UpdateMaocode', model: UpdateModel, message: UpdateMessage, events: IslandEvents })

const headlineOf = (status: UpdateStatus | null) => {
  if (status === null) return 'Reading the maocode checkout…'
  if (status.checkout === null) return 'No checkout to update'
  if (status.unavailable !== null) return 'Not checked yet'
  const tracking = `${status.checkout.remote}/${status.checkout.branch}`
  if (status.behind === 0) return `maocode is up to date with ${tracking}`
  return `${TextKit.plural({ count: status.behind, one: 'new revision' })} for maocode: review them, then Update`
}

/** Where the checkout is and what it follows: DSH's facts line under the headline. */
const factsView = UpdateDef.fragment((h, model: UpdateModel, status: UpdateStatus) => {
  const checkout = status.checkout
  if (checkout === null) return []
  const facts = [
    checkout.directory,
    `${checkout.remote}/${checkout.branch} · at ${checkout.head}`,
    status.fetchedAt === null ? 'never fetched here' : `fetched ${TextKit.age({ now: model.now, at: status.fetchedAt, style: 'detail' })}`,
  ]
  return h.ul
    .class(styles.facts)
    .attr('id', 'update-facts')
    .attr('aria-label', 'Checkout')
    .children(...facts.map((fact, index) => h.li.children(index === 0 ? fact : `· ${fact}`)))
})

/** The incoming revisions, newest first, then what taking them changes. */
const incomingView = UpdateDef.fragment((h, _model: UpdateModel, status: UpdateStatus) =>
  h.div.class(styles.section).children(
    h.h3.class(styles.heading).children('What’s new'),
    h.ul
      .attr('id', 'update-incoming')
      .attr('aria-label', 'What’s new')
      .class(styles.list)
      .children(
        ...status.incoming.map(revision =>
          h.li
            .key(revision.commit)
            .class(styles.row)
            .attr('data-revision', revision.short)
            .children(
              h.span.class(styles.id).children(revision.short),
              h.span.class(`${styles.subject} ${truncate}`).attr('data-tip', revision.subject).attr('data-tip-when', 'cut').children(revision.subject),
              h.span.class(styles.author).children(revision.author),
            ),
        ),
      ),
    status.behind > status.incoming.length ? h.p.class(panelClasses.note).children(`and ${status.behind - status.incoming.length} more`) : [],
    h.dl
      .class(styles.impact)
      .attr('id', 'update-impact')
      .children(
        h.dt.class(styles.term).children('Files'),
        h.dd.class(styles.value).children(String(status.files)),
        h.dt.class(styles.term).children('Installs'),
        h.dd.class(styles.value).children(status.installs ? 'dependencies changed: pnpm install' : 'nothing'),
        h.dt.class(styles.term).children('Restart'),
        h.dd.class(styles.value).children('needed afterwards: the server keeps the code it started with'),
      ),
  ),
)

const checkView = UpdateDef.fragment((h, model: UpdateModel, status: UpdateStatus) => {
  const busy = model.busy !== ''
  return h.div.class(styles.card).children(
    h.div.class(styles.head).children(
      h.p.class(styles.headline).attr('id', 'update-headline').children(headlineOf(status)),
      Button(h, { props: { type: 'button', disabled: busy || status.checkout === null }, onPress: UpdateMessage.ClickedCheck() })
        .attr('data-update-action', 'check')
        .class(buttonClasses.secondarySm)
        .children(model.busy === 'fetch' ? 'Checking…' : 'Check for updates'),
      Button(h, { props: { type: 'button', disabled: busy || !status.canApply }, onPress: UpdateMessage.ClickedUpdate() })
        .attr('data-update-action', 'apply')
        .class(buttonClasses.primarySm)
        .children(model.busy === 'apply' ? 'Updating…' : 'Update…'),
    ),
    factsView(h, model, status),
    status.unavailable === null ? [] : h.p.class(panelClasses.note).attr('id', 'update-unavailable').children(status.unavailable),
    status.blocked === null ? [] : h.p.class(panelClasses.note).attr('id', 'update-blocked').attr('role', 'status').children(status.blocked),
    status.incoming.length === 0 ? [] : incomingView(h, model, status),
    status.commands.length === 0 || status.behind === 0
      ? []
      : h.details
          .class(styles.hand)
          .attr('id', 'update-by-hand')
          .children(h.summary.children('Update by hand'), h.pre.class(styles.commands).children(status.commands.join('\n'))),
  )
})

/** What the update did, and the install and restart that finish it. */
const appliedView = UpdateDef.fragment((h, _model: UpdateModel, applied: UpdateApplied) =>
  h.section
    .class(styles.card)
    .attr('id', 'update-applied')
    .attr('aria-label', 'Last update')
    .children(
      h.p
        .class(styles.done)
        .attr('role', 'status')
        .children(`Updated ${applied.from} → ${applied.to}: ${TextKit.plural({ count: applied.count, one: 'revision' })}`),
      h.pre.class(styles.commands).children(applied.next.join('\n')),
    ),
)

export const UpdateMaocodeNoDeps = UpdateDef.make({
  init: $ => $.set({ status: null, now: 0, busy: 'read', error: '', applied: null }).run(LoadStatus.make()),
  update: {
    Loaded: ($, { status, now }) => $.evolve({ status, now, busy: '', error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: '', error: message }),
    ClickedCheck: $ => $.evolve({ busy: 'fetch', error: '' }).run(FetchUpdates.make()),
    ClickedUpdate: $ => {
      const status = $.model.status
      if (status === null || !status.canApply) return $.evolve({})
      return $.evolve({ busy: 'apply', error: '' }).run(
        AskUpdate.make({ behind: status.behind, branch: `${status.checkout?.remote ?? 'origin'}/${status.checkout?.branch ?? 'main'}` }),
      )
    },
    ConfirmedUpdate: $ => $.run(ApplyUpdate.make()),
    CancelledUpdate: $ => $.evolve({ busy: '' }),
    Applied: ($, { applied, now }) => $.evolve({ applied, status: applied.status, now, busy: '', error: '' }),
  },
  view: (h, model) =>
    h.div.children(
      h.section
        .attr('id', 'update-panel')
        .attr('aria-busy', String(model.busy !== ''))
        .attr('data-panel-page', '')
        .class(panelClasses.pageLane)
        .children(
          PanelParts.header(h, { title: 'Update maocode', subtitle: 'This checkout against its upstream: check, then update in one step.' }),
          model.error === '' ? [] : PanelParts.error(h, { message: model.error, id: 'update-error' }),
          model.status === null ? h.p.class(panelClasses.note).children(headlineOf(null)) : checkView(h, model, model.status),
          model.applied === null ? [] : appliedView(h, model, model.applied),
        ),
    ),
})

/** Update maocode on Effect UI: its reads and writes go through the page's connection, its question through the page dialog. */
export const UpdateMaocode = UpdateMaocodeNoDeps.pipe(
  Component.provide([LoadStatus.layer, FetchUpdates.layer, ApplyUpdate.layer, AskUpdate.layer.pipe(Layer.provide(PageDialog.layer))]),
)

export default { component: UpdateMaocode, events: IslandEvents } satisfies IslandModule
