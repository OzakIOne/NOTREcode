import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { Clock, Effect, Schema } from 'effect'
import {
  type FeatureMap,
  type FeatureRow,
  FeatureStatus,
  Source,
  SourceDiff,
  watchtowerDiff,
  watchtowerFeaturemap,
  watchtowerScan,
  watchtowerSources,
} from '../contracts.ts'
import { Comparison } from '../render.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The Watchtower panel, rebuilt after Feedly / Readwise Reader, GitHub's releases feed and Renovate's dependency dashboard
 * (plugins/watchtower/README.md): what is new leads, as one feed of commits and newly detected features
 * grouped by day, newest first, each named by its project, with a chip per project that narrows it (`watchtower.diff`);
 * a short attention strip says what needs a person (projects never scanned, folded into one line; scans older than 30
 * days) like Renovate's dashboard; the “they have, we don’t” gaps follow (`watchtower.featuremap`); the watched sources
 * come last, folded (`watchtower.sources`). **Scan now** (`watchtower.scan`) is the header's one action.
 *
 * No timer lives here: the `watchtower.weekly` run kind is the scheduler, so an idle page costs nothing. The panel never
 * offers `watchtower.report`, which writes files (`writeTo`); the report stays a CLI or agent action, and the panel reads
 * the diff it already recorded.
 */

/** One watched project as `watchtower.sources` returns it: its configuration and the last scan, if any. */
export const WatchSourceRow = Schema.Struct({
  source: Source,
  lastScanAt: Schema.NullOr(Schema.Int),
  lastHead: Schema.NullOr(Schema.String),
})
export type WatchSourceRow = typeof WatchSourceRow.Type

/** One feature at least one watched project has and notrecode does not, with the projects that have it. */
export const GapRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  group: Schema.String,
  /** notrecode’s own status: `no` or `partial`, never `yes` (that is what makes it a gap). */
  ours: FeatureStatus,
  projects: Schema.Array(Schema.String),
})
export type GapRow = typeof GapRow.Type

/** Features in “they have, we don’t” the panel lists before the report's tail takes over. */
const gapLimit = 8

/** How old a scan may be before the project needs attention: a month of another project's work unread. */
const staleAfter = 30 * 86_400_000

/** Attention rows shown before “Show all”: the strip is a nudge, never a second list (Renovate keeps it short). */
const attentionLimit = 3

export const WatchtowerMessage = UiSchema.TaggedEnum({
  Loaded: {
    rows: Schema.Array(WatchSourceRow),
    gaps: Schema.Array(GapRow),
    sinceAt: Schema.NullOr(Schema.Int),
    sources: Schema.Array(SourceDiff),
    /** What a read that was refused said, so one denied call still leaves the other two sections drawn. */
    error: Schema.String,
    /** When the read answered: what “30 days ago” and “today” are measured from. */
    now: Schema.Int,
  },
  ClickedScan: {},
  Scanned: { sources: Schema.Int },
  Failed: { message: Schema.String },
  /** Retry, after a first read that failed. */
  Retried: {},
  /** A project chip over the feed: `''` is every project. */
  PickedProject: { id: Schema.String },
  ToggledAttention: {},
})

/**
 * `watchtower.sources`, `watchtower.featuremap` and `watchtower.diff` in one read: opening the panel is one refresh of
 * everything it draws. A refused one keeps the others, so a server that serves the sources but not the map still shows
 * the list.
 */
export class LoadOverview extends Command.Service<LoadOverview>()('watchtower-island/LoadOverview', {
  args: {},
  success: WatchtowerMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      const settled = <A, E>(read: Effect.Effect<A, E>) => read.pipe(Effect.result)
      return () =>
        Effect.gen(function* () {
          const [sources, map, diff] = yield* Effect.all(
            [settled(client.invoke(watchtowerSources, {})), settled(client.invoke(watchtowerFeaturemap, {})), settled(client.invoke(watchtowerDiff, {}))],
            { concurrency: 'unbounded' },
          )

          const failures = [sources, map, diff].flatMap(value => (value._tag === 'Failure' ? [describeError(value.failure)] : []))
          // Nothing was read: a failed read, not an empty answer, so what an earlier one showed stays and Retry is offered.
          if (sources._tag === 'Failure' && map._tag === 'Failure' && diff._tag === 'Failure')
            return WatchtowerMessage.Failed({ message: [...new Set(failures)].join(' · ') })
          return WatchtowerMessage.Loaded({
            rows: sources._tag === 'Success' ? [...sources.success] : [],
            gaps: map._tag === 'Success' ? gapsOf(map.success) : [],
            sinceAt: diff._tag === 'Success' ? diff.success.sinceAt : null,
            sources: diff._tag === 'Success' ? [...diff.success.sources] : [],
            error: [...new Set(failures)].join(' · '),
            now: yield* Clock.currentTimeMillis,
          })
        })
    }),
  )
}

/** `watchtower.scan`: the person's scan, over every watched project at the plugin's configuration. */
export class ScanNow extends Command.Service<ScanNow>()('watchtower-island/ScanNow', {
  args: {},
  success: WatchtowerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(watchtowerScan, {}).pipe(
          Effect.match({
            onSuccess: scan => WatchtowerMessage.Scanned({ sources: scan.sources.length }),
            onFailure: error => WatchtowerMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The gaps of one feature map: the report's own selection, so the panel and `notre watchtower report` never disagree. */
const gapsOf = (map: FeatureMap): ReadonlyArray<GapRow> =>
  Comparison.theyHaveWeDont(map)
    .slice(0, gapLimit)
    .map((row: FeatureRow) => ({
      id: row.id,
      name: row.name,
      group: row.group,
      ours: row.ours.status,
      projects: map.projects.filter(project => row.cells[project.id]?.status === 'yes').map(project => project.name),
    }))

const styles = {
  dayHead: css.class({
    margin: 0,
    paddingBlock: 0.75,
    paddingInline: 2,
    fontSize: 'xs',
    fontWeight: 'medium',
    color: 'fg-subtle',
    backgroundColor: 'bg-muted',
    phone: { paddingInline: 1.5 },
  }),
  item: css.class({ minHeight: '40px', paddingBlock: 1 }),
  project: css.class({ flex: 'none', fontWeight: 'medium', fontSize: 'sm', color: 'fg' }),
  // On a phone the subject takes its own line under the project and the hash, like a mail list's preview line.
  subject: css.class({
    minWidth: 0,
    flex: '1 1 0',
    fontSize: 'sm',
    color: 'fg',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    phone: { order: 3, whiteSpace: 'normal', flexBasis: '100%' },
  }),
  aside: css.class({ phone: { marginLeft: 'auto' } }),
  attention: css.class({ minHeight: '40px', paddingBlock: 1, fontSize: 'sm' }),
  mark: css.class({ display: 'inline-block', flex: 'none', width: '8px', height: '8px', borderRadius: 'round' }),
  markWarning: css.class({ backgroundColor: 'warning' }),
  markMuted: css.class({ backgroundColor: 'fg-subtle' }),
  disclosure: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  summary: css.class({
    cursor: 'pointer',
    fontSize: 'md',
    fontWeight: 'medium',
    color: 'fg',
    width: 'fit-content',
    minHeight: '28px',
    phone: { minHeight: 'tap' },
  }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-pressed="true"]': { backgroundColor: 'bg-active', color: 'fg', borderColor: 'border-strong' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    phone: { minHeight: 'tap' },
  }),
  chipCount: css.class({ color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  link: css.class({
    border: 0,
    padding: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { textDecoration: 'underline' },
  }),
}

/** `2026-11-29` in UTC: the same day in every reader's browser. */
const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

const WatchtowerModel = Schema.Struct({
  rows: Schema.Array(WatchSourceRow),
  gaps: Schema.Array(GapRow),
  /** When the report the diff is measured against was recorded; `null` when none is recorded yet. */
  sinceAt: Schema.NullOr(Schema.Int),
  changes: Schema.Array(SourceDiff),
  /** False until the first read answers: "no report yet" is a fact about the installation, not the initial state. */
  loaded: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
  now: Schema.Int,
  /** The project the feed is narrowed to, this instance's own; `''` is every project. */
  project: Schema.String,
  /** Whether the attention strip shows every row or the first few. */
  allAttention: Schema.Boolean,
})

type WatchtowerModel = typeof WatchtowerModel.Type

const WatchtowerDef = Html.component({ name: 'Watchtower', model: WatchtowerModel, message: WatchtowerMessage, events: IslandEvents })

/** What the last scan says of one project: when, and the commit it read. */
const scanFacts = (row: WatchSourceRow): string =>
  row.lastScanAt === null ? 'never scanned' : `scanned ${day(row.lastScanAt)}${row.lastHead === null ? '' : ` at ${row.lastHead.slice(0, 7)}`}`

/** One line of the feed: a commit, or a feature the scan detected anew, with the project that shipped it. */
type FeedItem =
  | { readonly _tag: 'commit'; readonly key: string; readonly sourceId: string; readonly at: number; readonly subject: string; readonly hash: string }
  | { readonly _tag: 'feature'; readonly key: string; readonly sourceId: string; readonly at: number; readonly feature: string }

/** Every change of the diff as one reverse-chronological feed; a new feature is dated by the newest commit of its project. */
const feedOf = (model: WatchtowerModel): ReadonlyArray<FeedItem> =>
  model.changes
    .flatMap((change): ReadonlyArray<FeedItem> => {
      const commits = change.commits.map(commit => ({
        _tag: 'commit' as const,
        key: commit.hash,
        sourceId: change.sourceId,
        at: Date.parse(commit.at),
        subject: commit.subject,
        hash: commit.hash,
      }))
      const newest = commits.reduce((latest, commit) => Math.max(latest, commit.at), model.sinceAt ?? 0)
      const scanned = model.rows.find(row => row.source.id === change.sourceId)?.lastScanAt ?? null
      const at = commits.length === 0 ? (scanned ?? newest) : newest
      return [
        ...change.featuresAdded.map(feature => ({ _tag: 'feature' as const, key: `${change.sourceId}:${feature}`, sourceId: change.sourceId, at, feature })),
        ...commits,
      ]
    })
    .toSorted((a, b) => b.at - a.at)

const nameOf = (model: WatchtowerModel, sourceId: string): string => model.rows.find(row => row.source.id === sourceId)?.source.name ?? sourceId

/** A day heading in the reader's words: Today, Yesterday, then the date. */
const dayLabel = (now: number, at: number): string => {
  if (day(at) === day(now)) return 'Today'
  if (day(at) === day(now - 86_400_000)) return 'Yesterday'
  const date = new Date(at)
  const label = `${months[date.getUTCMonth()] ?? ''} ${date.getUTCDate()}`
  return date.getUTCFullYear() === new Date(now).getUTCFullYear() ? label : `${label}, ${date.getUTCFullYear()}`
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** What needs a person: projects never scanned (one line), then each scan older than a month. */
const attentionOf = (model: WatchtowerModel) => {
  const never = model.rows.filter(row => row.lastScanAt === null)
  const stale = model.rows.filter(row => row.lastScanAt !== null && model.now - row.lastScanAt > staleAfter)
  return { never, stale }
}

const attentionView = WatchtowerDef.fragment((h, model: WatchtowerModel) => {
  const { never, stale } = attentionOf(model)
  if (never.length === 0 && stale.length === 0) return null
  const names = never.map(row => row.source.name)
  const shownNames = names.slice(0, 6)
  const rows = [
    ...(never.length === 0
      ? []
      : [
          h.li
            .key('never')
            .attr('data-attention', 'never')
            .class(classes(panelClasses.row, styles.attention))
            .children(
              h.span.attr('aria-hidden', 'true').class(classes(styles.mark, styles.markMuted)),
              h.div
                .class(panelClasses.rowMain)
                .children(
                  h.span.class(panelClasses.rowTitle).children(`${TextKit.plural({ count: never.length, one: 'project' })} never scanned`),
                  h.span
                    .class(panelClasses.rowMeta)
                    .children(`${shownNames.join(', ')}${names.length > shownNames.length ? ` +${names.length - shownNames.length}` : ''}`),
                ),
            ),
        ]),
    ...stale.map(row =>
      h.li
        .key(`stale:${row.source.id}`)
        .attr('data-attention', `stale:${row.source.id}`)
        .class(classes(panelClasses.row, styles.attention))
        .children(
          h.span.attr('aria-hidden', 'true').class(classes(styles.mark, styles.markWarning)),
          h.span
            .class(panelClasses.rowTitle)
            .children(`${row.source.name} — last scanned ${TextKit.age({ now: model.now, at: row.lastScanAt ?? 0, style: 'detail' })}`),
        ),
    ),
  ]
  const shown = model.allAttention ? rows : rows.slice(0, attentionLimit)
  return h.section
    .attr('data-watchtower-attention', '')
    .class(panelClasses.section)
    .children(
      h.div.class(panelClasses.sectionHead).children(
        h.h2.class(panelClasses.sectionTitle).children('Needs attention'),
        rows.length > attentionLimit
          ? h.button
              .attr('type', 'button')
              .attr('data-attention-all', '')
              .class(styles.link)
              .on('click', () => WatchtowerMessage.ToggledAttention())
              .children(model.allAttention ? 'Show less' : `Show all ${rows.length}`)
          : [],
      ),
      h.ul.class(panelClasses.list).children(...shown),
    )
})

/** The feed: one chip per project that has news, then the items grouped by day, newest first. */
const feedView = WatchtowerDef.fragment((h, model: WatchtowerModel) => {
  const all = feedOf(model)
  const items = model.project === '' ? all : all.filter(item => item.sourceId === model.project)
  const projects = [...new Set(all.map(item => item.sourceId))]
  const scannedAny = model.rows.some(row => row.lastScanAt !== null)
  const heading = h.div
    .class(panelClasses.sectionHead)
    .children(
      h.h2.class(panelClasses.sectionTitle).children('What’s new'),
      model.sinceAt === null ? [] : h.span.class(panelClasses.note).children(`since the report of ${day(model.sinceAt)}`),
    )
  if (all.length === 0)
    return h.section.class(panelClasses.section).children(
      heading,
      h.div.attr('data-feed-empty', '').children(
        scannedAny
          ? PanelParts.empty(h, {
              icon: panelIcons.check,
              title: model.sinceAt === null ? 'Nothing new in the last scan' : `Nothing new since ${day(model.sinceAt)}`,
            })
          : PanelParts.empty(h, {
              icon: panelIcons.search,
              title: 'Nothing scanned yet',
              text: 'A scan reads each watched project once, read-only.',
              action: model.busy ? undefined : { label: 'Scan now', onPress: WatchtowerMessage.ClickedScan() },
            }),
      ),
    )
  const groups: Array<{ day: string; label: string; items: Array<FeedItem> }> = []
  for (const item of items) {
    const key = day(item.at)
    const last = groups.at(-1)
    if (last !== undefined && last.day === key) last.items.push(item)
    else groups.push({ day: key, label: dayLabel(model.now, item.at), items: [item] })
  }
  const chip = (id: string, label: string, count: number) =>
    h.button
      .key(id === '' ? '(all)' : id)
      .attr('type', 'button')
      .attr('data-feed-project', id === '' ? 'all' : id)
      .attr('aria-pressed', String(model.project === id))
      .class(styles.chip)
      .on('click', () => WatchtowerMessage.PickedProject({ id }))
      .children(label, h.span.class(styles.chipCount).children(String(count)))
  return h.section
    .attr('data-watchtower-feed', '')
    .class(panelClasses.section)
    .children(
      heading,
      projects.length < 2
        ? []
        : h.div
            .attr('role', 'group')
            .attr('aria-label', 'Project')
            .class(panelClasses.chips)
            .children(chip('', 'All', all.length), ...projects.map(id => chip(id, nameOf(model, id), all.filter(item => item.sourceId === id).length))),
      h.ul
        .attr('id', 'watchtower-feed')
        .class(panelClasses.list)
        .children(
          ...groups.flatMap(group => [
            h.li.key(`day:${group.day}`).attr('data-feed-day', group.day).class(styles.dayHead).children(group.label),
            ...group.items.map(item =>
              item._tag === 'commit'
                ? h.li
                    .key(item.key)
                    .attr('data-feed-item', item.hash.slice(0, 8))
                    .class(classes(panelClasses.row, styles.item))
                    .children(
                      h.span.class(styles.project).children(nameOf(model, item.sourceId)),
                      h.span.class(styles.subject).attr('data-tip', item.subject).attr('data-tip-when', 'cut').children(item.subject),
                      h.span.class(classes(panelClasses.rowAside, styles.aside)).children(h.span.class(panelClasses.mono).children(item.hash.slice(0, 7))),
                    )
                : h.li
                    .key(item.key)
                    .attr('data-feed-feature', item.key)
                    .class(classes(panelClasses.row, styles.item))
                    .children(
                      h.span.class(styles.project).children(nameOf(model, item.sourceId)),
                      h.span.class(panelClasses.chipAccent).children('New feature'),
                      h.span.class(styles.subject).children(item.feature),
                    ),
            ),
          ]),
        ),
    )
})

/** The gaps: what a watched project has, which projects lead, and what notrecode has instead. */
const gapsView = WatchtowerDef.fragment((h, model: WatchtowerModel) =>
  model.gaps.length === 0
    ? h.p.attr('id', 'watchtower-gaps-empty').class(panelClasses.note).children('Nothing: every feature a watched project has, notrecode has too.')
    : h.ul
        .attr('id', 'watchtower-gaps')
        .class(panelClasses.list)
        .children(
          ...model.gaps.map(gap =>
            h.li
              .key(gap.id)
              .attr('data-gap', gap.id)
              .class(classes(panelClasses.row, styles.item))
              .children(
                h.div
                  .class(panelClasses.rowMain)
                  .children(
                    h.span.class(panelClasses.rowTitle).children(gap.name),
                    h.span.class(panelClasses.rowMeta).children(`${gap.group} · ${gap.projects.join(', ')}`),
                  ),
                h.span
                  .class(gap.ours === 'partial' ? panelClasses.chipWarning : panelClasses.chip)
                  .children(gap.ours === 'partial' ? 'partial here' : 'missing here'),
              ),
          ),
        ),
)

/** The watched sources, folded: the scanned ones with their last read; the never-scanned ones are the attention line. */
const sourcesView = WatchtowerDef.fragment((h, model: WatchtowerModel) => {
  const scanned = model.rows.filter(row => row.lastScanAt !== null).toSorted((a, b) => (b.lastScanAt ?? 0) - (a.lastScanAt ?? 0))
  if (model.rows.length === 0)
    return h.p
      .attr('id', 'watchtower-sources-empty')
      .class(panelClasses.note)
      .children('No project is watched yet: add one in Settings › Watchtower, then Scan now.')
  return h.details
    .attr('data-watchtower-sources', '')
    .class(styles.disclosure)
    .children(
      h.summary.class(styles.summary).children(`Sources · ${model.rows.length} watched, ${scanned.length} scanned`),
      scanned.length === 0
        ? []
        : h.ul
            .attr('id', 'watchtower-sources')
            .class(panelClasses.list)
            .children(
              ...scanned.map(row =>
                h.li
                  .key(row.source.id)
                  .attr('data-source', row.source.id)
                  .class(classes(panelClasses.row, styles.item))
                  .children(
                    h.span.class(styles.subject).children(row.source.name),
                    h.span.attr('data-source-scan', row.source.id).class(panelClasses.rowAside).children(scanFacts(row)),
                  ),
              ),
            ),
    )
})

export const WatchtowerNoDeps = WatchtowerDef.make({
  // One read at mount: the panel has no timer, so an idle page costs nothing and the weekly run is the scheduler.
  init: $ =>
    $.set({ rows: [], gaps: [], sinceAt: null, changes: [], loaded: false, notice: '', error: '', busy: false, now: 0, project: '', allAttention: false }).run(
      LoadOverview.make(),
    ),
  update: {
    Loaded: ($, { rows, gaps, sinceAt, sources, error, now }) => $.evolve({ rows, gaps, sinceAt, changes: sources, loaded: true, busy: false, error, now }),
    ClickedScan: $ => $.evolve({ busy: true, notice: '', error: '' }).run(ScanNow.make()),
    Scanned: ($, { sources }) =>
      $.evolve({ busy: false, error: '', notice: `Scanned ${TextKit.plural({ count: sources, one: 'source' })}.` }).run(LoadOverview.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Retried: $ => $.evolve({ error: '' }).run(LoadOverview.make()),
    PickedProject: ($, { id }) => $.evolve({ project: $.model.project === id ? '' : id }),
    ToggledAttention: $ => $.evolve({ allAttention: !$.model.allAttention }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'watchtower-panel')
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Watchtower',
          count: model.loaded ? feedOf(model).length : undefined,
          actions: [
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WatchtowerMessage.ClickedScan() })
              .attr('data-action', 'scan')
              .class(buttonClasses.primarySm)
              .children('Scan now'),
          ],
        }),
        model.error === ''
          ? h.p.attr('id', 'watchtower-error')
          : model.loaded
            ? PanelParts.error(h, { message: model.error, id: 'watchtower-error' })
            : h.div.attr('id', 'watchtower-error').children(
                PanelParts.failedRead(h, {
                  title: 'Couldn’t read the watched projects. Nothing was changed.',
                  reason: model.error,
                  retry: WatchtowerMessage.Retried(),
                }),
              ),
        model.notice === ''
          ? h.p.attr('id', 'watchtower-notice')
          : h.p.attr('id', 'watchtower-notice').attr('role', 'status').attr('data-watchtower-notice', '').class(panelClasses.notice).children(model.notice),
        // A refused read knows nothing: the alert says why, and no empty state claims there is nothing new or no gap.
        !model.loaded && model.error === ''
          ? PanelParts.loading(h, { label: 'Reading the watched projects' })
          : model.error !== '' && model.rows.length === 0 && model.changes.length === 0 && model.gaps.length === 0
            ? []
            : [
                attentionView(h, model),
                feedView(h, model),
                h.section.class(panelClasses.section).children(h.h2.class(panelClasses.sectionTitle).children('They have, we don’t'), gapsView(h, model)),
                sourcesView(h, model),
              ],
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const WatchtowerEvents = IslandEvents

/** The panel on Effect UI: its one read and its one write go through the page's connection. */
export const Watchtower = WatchtowerNoDeps.pipe(Component.provide([LoadOverview.layer, ScanNow.layer]))

export default { component: Watchtower, events: WatchtowerEvents } satisfies IslandModule
