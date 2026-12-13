import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { Effect, Layer, Schema } from 'effect'
import { type DiskThread, diskPreview, diskReclaim, diskScan, diskUsage } from '../contracts.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The Storage panel: the volume and its floor, each thread's workspace ranked by what reclaiming it would free, the
 * shared caches, and the preview receipt a person confirms before anything is removed. Docker's disk usage gives the
 * four numbers (size / shared / unique / reclaimable) and the in-use refusals; DaisyDisk and Nix give the receipt shape
 * (gather, review, commit). Nothing is preselected; a blocked row names the action that would unblock it.
 * `plugins/disk/README.md`.
 */

/** Bytes as one short line in the reader's units, tabular in the table because every number is compared down a column. */
const bytes = (value: number): string => {
  if (value >= 1024 ** 4) return `${(value / 1024 ** 4).toFixed(1)} TB`
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`
  return `${String(value)} B`
}

/** Sort and the expanded row are this panel's own: two Storage panels sort and open rows independently. */
export const diskUrl = PanelUrl.make({
  plugin: 'disk',
  fields: { sort: Schema.String, expanded: Schema.String },
  defaults: { sort: 'reclaimable', expanded: '' },
})

const sortOrders = ['reclaimable', 'size', 'name'] as const
type SortOrder = (typeof sortOrders)[number]
const sortLabels = { reclaimable: 'Reclaimable', size: 'Size', name: 'Name' } satisfies Record<SortOrder, string>

const sortedThreads = (threads: ReadonlyArray<DiskThread>, sort: string): ReadonlyArray<DiskThread> => {
  // SAFETY: the guard proves `sort` is one of the three declared orders before it is read as one.
  const order = (sortOrders as ReadonlyArray<string>).includes(sort) ? (sort as SortOrder) : 'reclaimable'
  if (order === 'name') return [...threads].toSorted((left, right) => left.title.localeCompare(right.title))
  if (order === 'size') return [...threads].toSorted((left, right) => right.sizeBytes - left.sizeBytes)
  return [...threads].toSorted((left, right) => right.uniqueBytes - left.uniqueBytes)
}

const minutesAgo = (at: number | null): string => {
  if (at === null) return 'never'
  const minutes = Math.max(0, Math.round((WallClock.currentTimeMillis() - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${String(minutes)} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${String(hours)} h ago`
  return `${String(Math.round(hours / 24))} days ago`
}

export const DiskMessage = UiSchema.TaggedEnum({
  Loaded: { usage: diskUsage.output, focus: Schema.String },
  Failed: { message: Schema.String },
  ClickedScan: {},
  Scanned: { state: Schema.String },
  ClickedPreview: { kind: Schema.Literal('store-prune'), id: Schema.String },
  ClickedReview: { path: Schema.String },
  ToggledCaveat: {},
  Previewed: { receipt: diskPreview.output },
  ReadUrl: { sort: Schema.String, expanded: Schema.String },
  ClickedSort: { sort: Schema.String },
  ClickedExpand: { thread: Schema.String },
  ClickedReclaim: {},
  Cancelled: {},
  Confirmed: {},
  Reclaimed: { result: diskReclaim.output },
})

export class LoadUsage extends Command.Service<LoadUsage>()('disk-island/LoadUsage', {
  args: {},
  success: DiskMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      return () => {
        const decoded = Schema.decodeUnknownOption(IslandPathParams)(params)
        const focus = decoded._tag === 'Some' ? (decoded.value.path ?? '') : ''
        return client.invoke(diskUsage, {}).pipe(
          Effect.match({
            onSuccess: usage => DiskMessage.Loaded({ usage, focus }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
      }
    }),
  )
}

/** One walk in the background; the panel keeps drawing the previous numbers until the next read lands. */
export class Scan extends Command.Service<Scan>()('disk-island/Scan', {
  args: {},
  success: DiskMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(diskScan, {}).pipe(
          Effect.match({
            onSuccess: answer => DiskMessage.Scanned({ state: answer.state }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The receipt for one item: bytes that die, bytes that stay shared, rebuild cost, what is skipped. */
export class Preview extends Command.Service<Preview>()('disk-island/Preview', {
  args: { kind: Schema.Literal('store-prune'), id: Schema.String },
  success: DiskMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ kind, id }: { readonly kind: 'store-prune'; readonly id: string }) =>
        client.invoke(diskPreview, { kind, ids: [id] }).pipe(
          Effect.match({
            onSuccess: receipt => DiskMessage.Previewed({ receipt }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The confirmation is a person's: the page dialog asks, and only its answer runs the removal. */
export class AskReclaim extends Command.Service<AskReclaim>()('disk-island/AskReclaim', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String },
  success: DiskMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return ({ title, body, confirmLabel }: { readonly title: string; readonly body: string; readonly confirmLabel: string }) =>
        askPerson<typeof DiskMessage.Type>(dialogs, {
          plugin: 'disk',
          title,
          body,
          confirmLabel,
          tone: 'danger',
          yes: DiskMessage.Confirmed(),
          no: DiskMessage.Cancelled(),
          busy: message => DiskMessage.Failed({ message }),
        })
    }),
  )
}

export class Reclaim extends Command.Service<Reclaim>()('disk-island/Reclaim', {
  args: { kind: Schema.Literal('store-prune'), ids: Schema.Array(Schema.String), expectedFreeBytes: Schema.Number },
  success: DiskMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ kind, ids, expectedFreeBytes }: { readonly kind: 'store-prune'; readonly ids: ReadonlyArray<string>; readonly expectedFreeBytes: number }) =>
        client.invoke(diskReclaim, { kind, ids: [...ids], expectedFreeBytes, confirm: true }).pipe(
          Effect.match({
            onSuccess: result => DiskMessage.Reclaimed({ result }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** What a blocked row's own state means for reclaiming it, in one phrase. */
/** How long a write keeps a workspace out of reclaim: the server's own `disk.liveWriteMs`, in the row's words. */
const liveWriteMinutes = 10 * 60_000

const reclaimWords = (state: DiskThread['state']): string => {
  if (state === 'running') return 'reclaim at end of turn'
  if (state === 'idle') return `settles ${String(Math.round(liveWriteMinutes / 60_000))} min after its last write`
  if (state === 'unknown') return 'no writer recorded, so it is treated as in use'
  return 'reclaim now'
}

const styles = {
  volume: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, paddingBlock: 1 }),
  track: css.class({ position: 'relative', paddingBlock: 1 }),
  bar: css.class({ height: '10px', borderRadius: 'xs', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  used: css.class({ height: '100%', backgroundColor: 'fg-muted' }),
  tick: css.class({ position: 'absolute', top: 0, height: '10px', width: '2px', backgroundColor: 'danger' }),
  facts: css.class({
    display: 'flex',
    gap: 2,
    flexWrap: 'wrap',
    alignItems: 'baseline',
    color: 'fg-muted',
    fontSize: 'sm',
    fontVariantNumeric: 'tabular-nums',
    phone: { gap: 1, rowGap: 0.5 },
  }),
  number: css.class({ textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  foot: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  meta: css.class({ color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 1.5,
    flexWrap: 'wrap',
    phone: { flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 },
  }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  splitTrack: css.class({ backgroundColor: 'bg-muted', borderRadius: 'xs', overflow: 'hidden' }),
  split: css.class({ display: 'flex', height: '6px' }),
  unique: css.class({ backgroundColor: 'accent' }),
  // Bytes we could not confirm are not the same promise as reclaimable ones: a quieter, striped fill.
  uniqueUnknown: css.class({
    backgroundColor: 'bg-muted',
    $raw: { backgroundImage: 'repeating-linear-gradient(45deg, var(--notre-color-border-strong) 0 2px, transparent 2px 5px)' },
  }),
  shared: css.class({ backgroundColor: 'border-strong' }),
  legend: css.class({ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center', color: 'fg-muted', fontSize: 'xs' }),
  legendItem: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75 }),
  legendUnique: css.class({ display: 'inline-block', width: '10px', height: '6px', borderRadius: 'xs', backgroundColor: 'accent' }),
  legendShared: css.class({ display: 'inline-block', width: '10px', height: '6px', borderRadius: 'xs', backgroundColor: 'border-strong' }),
  roles: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  // Status is plain text: no border, no pill (owner rule, DESIGN.md).
  chip: css.class({ fontSize: 'xs', color: 'fg-muted' }),
  quietLink: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  linkButton: css.class({
    display: 'inline',
    background: 'none',
    borderWidth: 0,
    padding: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    cursor: 'pointer',
    textDecoration: 'none',
    _hover: { textDecoration: 'underline', color: 'fg' },
  }),
  warning: css.class({ color: 'danger-ink', fontSize: 'sm' }),
  caveat: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }),
  receipt: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  receiptHead: css.class({ display: 'flex', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap', fontWeight: 'medium' }),
  never: css.class({ fontSize: 'sm', color: 'fg-muted' }),
}

const IslandPathParams = Schema.Struct({ path: Schema.optionalKey(Schema.String) })

const DiskModel = Schema.Struct({
  focusPath: Schema.String,
  caveatOpen: Schema.Boolean,
  sort: Schema.String,
  expanded: Schema.String,
  usage: Schema.NullOr(diskUsage.output),
  receipt: Schema.NullOr(diskPreview.output),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type DiskModel = typeof DiskModel.Type

const DiskDef = Html.component({ name: 'Storage', model: DiskModel, message: DiskMessage, events: IslandEvents })

const threadRow = DiskDef.fragment((h, model: DiskModel, thread: DiskThread, maxTotal: number) => {
  const reclaimable = Math.max(0, thread.uniqueBytes)
  const total = Math.max(1, thread.sizeBytes)
  // Every bar shares one scale (the largest workspace), so a short row cannot look as comparable as a full one.
  const widthShare = Math.max(2, Math.round((thread.sizeBytes / Math.max(1, maxTotal)) * 100))
  const uniqueShare = Math.round((thread.uniqueBytes / total) * 100)
  return h.li
    .key(thread.thread)
    .class(styles.row)
    .attr('data-disk-thread', thread.thread)
    .attr('data-disk-focus', String(thread.path === model.focusPath))
    .children(
      h.div.class(styles.head).children(
        h.span.class(styles.title).children(thread.title),
        h.span.class(styles.facts).children(
          h.span.class(styles.chip).children(thread.state),
          h.span
            .class(styles.number)
            .attr('data-disk-reclaimable', '')
            .children(
              thread.state === 'running'
                ? `${bytes(reclaimable)} after turn`
                : thread.state === 'unknown'
                  ? `${bytes(reclaimable)} unconfirmed`
                  : `${bytes(reclaimable)} reclaimable`,
            ),
          h.span.class(styles.number).children(`${bytes(thread.sizeBytes)} total`),
        ),
      ),
      h.div
        .class(styles.splitTrack)
        .attr('style', `width:${String(widthShare)}%`)
        .children(
          h.div
            .attr('role', 'img')
            .attr(
              'aria-label',
              `${bytes(thread.uniqueBytes)} frees when this workspace goes, ${bytes(thread.sharedBytes)} stays shared; bar scaled to the largest workspace`,
            )
            .class(styles.split)
            .children(
              h.div.class(thread.state === 'unknown' ? styles.uniqueUnknown : styles.unique).attr('style', `width:${String(uniqueShare)}%`),
              h.div.class(styles.shared).attr('style', `width:${String(100 - uniqueShare)}%`),
            ),
        ),
      model.expanded === thread.thread
        ? h.div
            .class(styles.roles)
            .children(
              `checkout ${bytes(thread.roles.checkout)} · dependencies ${bytes(thread.roles.dependencies)} · scratch ${bytes(thread.roles.scratch)} · artifacts ${bytes(thread.roles.artifacts)} · unique ${bytes(thread.uniqueBytes)} · shared ${bytes(thread.sharedBytes)}`,
            )
        : h.span,
      h.div.class(styles.foot).children(
        h.span
          .class(styles.meta)
          .children(
            thread.blocked === null ? `last write ${minutesAgo(thread.lastWriteAt)}` : thread.blocked,
            thread.sharedBytes === 0 ? h.span : ` · ${bytes(thread.sharedBytes)} shared`,
          ),
        h.span.class(styles.actions).children(
          Button(h, { props: { type: 'button' }, onPress: DiskMessage.ClickedExpand({ thread: thread.thread }) })
            .attr('data-disk-action', 'expand')
            .class(buttonClasses.secondarySm)
            .children(model.expanded === thread.thread ? 'Hide breakdown' : 'Breakdown'),
          h.button
            .attr('type', 'button')
            .attr('data-disk-action', 'review')
            .attr('aria-label', `Review ${thread.title} in Leftovers`)
            .attr('data-tip', 'Review in Leftovers')
            .class(styles.linkButton)
            .on('click', DiskMessage.ClickedReview({ path: thread.path }))
            .children('Leftovers'),
          thread.blocked === null ? h.span : h.span.class(styles.never).children(reclaimWords(thread.state)),
        ),
      ),
    )
})

const receiptView = DiskDef.fragment((h, model: DiskModel) => {
  const receipt = model.receipt
  if (receipt === null) return h.div
  return h.div
    .attr('data-disk-receipt', '')
    .class(styles.receipt)
    .children(
      h.div
        .class(styles.receiptHead)
        .children(
          h.span.children('Reclaim receipt'),
          h.span.class(styles.facts).children(`${bytes(receipt.expectedFreeBytes)} frees · ${bytes(receipt.staysSharedBytes)} stays shared`),
        ),
      receipt.items.length === 0
        ? h.p.class(panelClasses.note).children('Nothing in this selection can be reclaimed right now.')
        : h.ul.class(panelClasses.list).children(
            ...receipt.items.map(item =>
              h.li
                .key(item.id)
                .class(styles.row)
                .children(
                  h.span.class(styles.title).children(item.label),
                  h.span
                    .class(styles.facts)
                    .children(
                      `${bytes(item.uniqueBytes)} frees now · ${bytes(item.sizeBytes)} total`,
                      item.rebuild === null ? 'permanent; its work must be integrated first' : `regenerable: ${item.rebuild}`,
                    ),
                ),
            ),
          ),
      receipt.skipped.length === 0
        ? []
        : h.ul
            .attr('data-disk-skipped', '')
            .class(panelClasses.list)
            .children(
              ...receipt.skipped.map(item =>
                h.li
                  .key(item.id)
                  .class(styles.row)
                  .children(
                    h.span.class(styles.title).children(item.label),
                    h.span.class(styles.facts).children(`${item.detail} — ${item.action ?? 'cannot be reclaimed now'}`),
                  ),
              ),
            ),
      h.div.class(styles.facts).children(
        receipt.stale ? h.span.class(styles.never).children('These numbers are stale: rescan before you reclaim.') : h.span,
        receipt.items.length === 0
          ? h.span
          : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DiskMessage.ClickedReclaim() })
              .attr('data-disk-action', 'reclaim')
              .class(buttonClasses.danger)
              .children(`Reclaim ${bytes(receipt.expectedFreeBytes)}`),
        Button(h, { props: { type: 'button' }, onPress: DiskMessage.Cancelled() })
          .attr('data-disk-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    )
})

export const DiskNoDeps = DiskDef.make({
  init: $ =>
    $.set({ focusPath: '', caveatOpen: false, sort: 'reclaimable', expanded: '', usage: null, receipt: null, notice: '', error: '', busy: false }).run(
      LoadUsage.make(),
      diskUrl.load(values => DiskMessage.ReadUrl({ sort: values.sort, expanded: values.expanded })),
    ),
  update: {
    ReadUrl: ($, { sort, expanded }) => $.evolve({ sort, expanded }),
    ClickedSort: ($, { sort }) => $.evolve({ sort }).run(diskUrl.save({ sort })),
    ClickedExpand: ($, { thread }) => {
      const expanded = $.model.expanded === thread ? '' : thread
      return $.evolve({ expanded }).run(diskUrl.save({ expanded }))
    },
    Loaded: ($, { usage, focus }) => $.evolve({ usage, focusPath: focus, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedScan: $ => $.evolve({ busy: true, notice: '', error: '' }).run(Scan.make()),
    Scanned: ($, { state }) =>
      $.evolve({ notice: state === 'queued' ? 'A walk started; these numbers stay until it lands.' : `The walk is ${state}.` }).run(LoadUsage.make()),
    ClickedPreview: ($, { kind, id }) => $.evolve({ busy: true, receipt: null, error: '' }).run(Preview.make({ kind, id })),
    Previewed: ($, { receipt }) => $.evolve({ receipt, busy: false, error: '' }),
    ClickedReview: ($, { path }) => $.emit(IslandEvents.OpenPanel({ kind: 'leftovers', params: { path } })),
    ToggledCaveat: $ => $.evolve({ caveatOpen: !$.model.caveatOpen }),
    Cancelled: $ => $.evolve({ receipt: null, busy: false }),
    ClickedReclaim: $ => {
      const receipt = $.model.receipt
      if (receipt === null) return $.evolve({})
      return $.evolve({ busy: true, error: '' }).run(
        AskReclaim.make({
          title: `Reclaim ${bytes(receipt.expectedFreeBytes)}?`,
          body: `${String(receipt.items.length)} item(s) are removed permanently, each through the operation that owns it. Every byte shown as shared stays with what still holds it.`,
          confirmLabel: 'Reclaim',
        }),
      )
    },
    Confirmed: $ => {
      const receipt = $.model.receipt
      if (receipt === null) return $.evolve({ busy: false })
      const kind = 'store-prune' as const
      return $.evolve({ busy: true, error: '' }).run(
        Reclaim.make({ kind, ids: receipt.items.map(item => item.id), expectedFreeBytes: receipt.expectedFreeBytes }),
      )
    },
    Reclaimed: ($, { result }) =>
      $.evolve({
        receipt: null,
        busy: false,
        notice: `Freed ${bytes(result.freedBytes)} of ${bytes(result.promisedBytes)} promised${result.failed.length === 0 ? '' : `; ${String(result.failed.length)} item(s) refused`}.`,
        error: result.failed[0]?.hint ?? '',
      }).run(LoadUsage.make()),
  },
  view: (h, model) => {
    const usage = model.usage
    if (usage === null)
      return h.section
        .attr('data-disk-panel', '')
        .attr('aria-busy', String(model.busy))
        .attr('data-panel-page', '')
        .class(panelClasses.pageLane)
        .class(phoneTargets)
        .children(
          PanelParts.header(h, { title: 'Storage', subtitle: 'What the threads and the shared caches cost, and what reclaiming them would free.' }),
          model.error === ''
            ? h.p.attr('data-disk-loading', '').class(panelClasses.note).children('Reading the last walk…')
            : h.p.attr('data-disk-error', '').attr('role', 'alert').class(panelClasses.error).children(model.error),
        )
    const usedPercent =
      usage.volume.totalBytes === 0 ? 0 : Math.round(((usage.volume.totalBytes - usage.volume.availableBytes) / usage.volume.totalBytes) * 100)
    const floorPercent = usage.volume.totalBytes === 0 ? 0 : (usage.volume.floorBytes / usage.volume.totalBytes) * 100
    return h.section
      .attr('data-disk-panel', '')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .class(phoneTargets)
      .children(
        PanelParts.header(h, { title: 'Storage', subtitle: 'What the threads and the shared caches cost, and what reclaiming them would free.' }),
        h.div.class(styles.volume).children(
          h.div
            .attr('role', 'img')
            .attr('aria-label', `${bytes(usage.volume.availableBytes)} free of ${bytes(usage.volume.totalBytes)}`)
            .class(styles.track)
            .children(
              h.div.class(styles.bar).children(h.div.class(styles.used).attr('style', `width:${String(usedPercent)}%`)),
              h.div.class(styles.tick).attr('style', `left:${String(Math.max(0, 100 - floorPercent))}%`),
            ),
          h.div.class(styles.facts).children(
            h.span.children(`used ${bytes(usage.volume.totalBytes - usage.volume.availableBytes)} of ${bytes(usage.volume.totalBytes)}`),
            h.span.children(`${bytes(usage.volume.availableBytes)} free`),
            h.span
              .class(usage.volume.availableBytes < usage.volume.floorBytes ? styles.warning : styles.never)
              .children(
                usage.volume.availableBytes < usage.volume.floorBytes
                  ? `under the ${bytes(usage.volume.floorBytes)} floor: reclaim or prune now`
                  : `warn below ${bytes(usage.volume.floorBytes)}`,
              ),
            h.span.children(`walk ${minutesAgo(usage.scan.at)} · ${usage.scan.accuracy}`),
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DiskMessage.ClickedScan() })
              .attr('data-disk-action', 'scan')
              .class(buttonClasses.secondarySm)
              .children('Rescan'),
          ),
          usage.scan.uncertainty === null
            ? h.span
            : h.div.class(styles.caveat).children(
                h.button
                  .attr('type', 'button')
                  .attr('data-disk-action', 'caveat')
                  .attr('aria-expanded', String(model.caveatOpen))
                  .class(styles.linkButton)
                  .on('click', DiskMessage.ToggledCaveat())
                  .children(model.caveatOpen ? 'Hide why it is estimated' : 'Why these sizes are estimated'),
                model.caveatOpen ? h.span.class(styles.roles).children(usage.scan.uncertainty) : h.span,
              ),
          usage.scan.errors.length === 0
            ? h.span
            : h.span.class(styles.roles).children(usage.scan.errors.map(error => `${error.path}: ${error.reason}`).join(' · ')),
        ),
        model.error === '' ? h.span : h.p.attr('data-disk-error', '').attr('role', 'alert').class(panelClasses.error).children(model.error),
        model.notice === '' ? h.span : h.p.attr('data-disk-notice', '').attr('role', 'status').class(panelClasses.note).children(model.notice),
        h.div.class(styles.head).children(
          h.h2.class(panelClasses.sectionTitle).children(`Threads (${String(usage.threads.length)})`),
          h.div.class(styles.facts).children(
            h.span.class(styles.never).children('Sort by'),
            ...sortOrders.map(order =>
              Button(h, { props: { type: 'button' }, onPress: DiskMessage.ClickedSort({ sort: order }) })
                .attr('data-disk-sort', order)
                .attr('aria-pressed', String((model.sort === '' ? 'reclaimable' : model.sort) === order))
                .class(model.sort === order ? buttonClasses.secondarySm : buttonClasses.ghost)
                .children(sortLabels[order]),
            ),
          ),
        ),
        usage.threads.length === 0
          ? h.span
          : h.div
              .class(styles.legend)
              .children(
                h.span.class(styles.legendItem).attr('data-disk-legend', 'unique').children(h.span.class(styles.legendUnique), 'frees when it goes'),
                h.span.class(styles.legendItem).attr('data-disk-legend', 'shared').children(h.span.class(styles.legendShared), 'stays shared'),
              ),
        usage.threads.length === 0
          ? h.p
              .attr('data-disk-empty', '')
              .class(panelClasses.note)
              .children(
                usage.roots.length === 0
                  ? 'No root is measured yet. A thread workspace appears here after its first turn, or add a folder with `notre disk roots add`.'
                  : 'Every measured root belongs to something else: the shared caches are below.',
              )
          : h.ul
              .attr('data-disk-threads', '')
              .class(panelClasses.list)
              .children(
                ...sortedThreads(usage.threads, model.sort)
                  .toSorted((left, right) => (left.path === model.focusPath ? -1 : right.path === model.focusPath ? 1 : 0))
                  .map(thread => threadRow(h, model, thread, Math.max(...usage.threads.map(row => row.sizeBytes), 1))),
              ),
        h.h2.class(panelClasses.sectionTitle).children('Shared stores'),
        usage.stores.length === 0
          ? h.p.class(panelClasses.note).children('No shared cache is measured on this machine.')
          : h.ul
              .attr('data-disk-stores', '')
              .class(panelClasses.list)
              .children(
                ...usage.stores.map(store =>
                  h.li
                    .key(store.id)
                    .class(styles.row)
                    .attr('data-disk-store', store.id)
                    .children(
                      h.div
                        .class(styles.head)
                        .children(h.span.class(styles.title).children(store.label), h.span.class(styles.facts).children(bytes(store.sizeBytes))),
                      h.span.class(styles.roles).children(store.hint),
                      h.div.class(styles.facts).children(
                        Button(h, {
                          props: { type: 'button', disabled: model.busy },
                          onPress: DiskMessage.ClickedPreview({ kind: 'store-prune', id: store.id }),
                        })
                          .attr('data-disk-action', 'preview-store')
                          .class(buttonClasses.secondarySm)
                          .children('Preview prune…'),
                      ),
                    ),
                ),
              ),
        usage.unattributed.length === 0
          ? h.span
          : h.div.children(
              h.h2.class(panelClasses.sectionTitle).children('Unattributed'),
              h.ul
                .attr('data-disk-unattributed', '')
                .class(panelClasses.list)
                .children(
                  ...usage.unattributed.map(row =>
                    h.li
                      .key(row.path)
                      .class(styles.row)
                      .children(h.span.class(styles.title).children(row.label), h.span.class(styles.facts).children(`${bytes(row.sizeBytes)} · ${row.hint}`)),
                  ),
                ),
            ),
        receiptView(h, model),
        usage.ledger.length === 0
          ? h.span
          : h.div.children(
              h.h2.class(panelClasses.sectionTitle).children('Last reclaims'),
              h.ul
                .attr('data-disk-ledger', '')
                .class(panelClasses.list)
                .children(
                  ...usage.ledger.map(row =>
                    h.li
                      .key(`${String(row.at)}-${row.kind}`)
                      .class(styles.facts)
                      .children(
                        `${minutesAgo(row.at)}: ${row.kind}, ${String(row.items)} item(s), promised ${bytes(row.promisedBytes)}, freed ${bytes(row.freedBytes)}`,
                      ),
                  ),
                ),
            ),
      )
  },
})

export const DiskEvents = IslandEvents

export const Disk = DiskNoDeps.pipe(
  Component.provide([LoadUsage.layer, Scan.layer, Preview.layer, Reclaim.layer, AskReclaim.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: Disk, events: DiskEvents } satisfies IslandModule
