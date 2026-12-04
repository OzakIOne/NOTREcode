import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { ActivityEntry, activityList, KindReport } from '../contracts.ts'
import { Effect, Schema, Stream } from 'effect'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, PluginUrl } from '@maocode/web-plugin'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { PluginUrlState } from '@maocode/web-plugin/url-state'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * The Activity panel (`plans/activity-log.md`): one newest-first timeline over `activity.list` — runs, guard decisions,
 * traces, background failures, trigger fires, plugin generations and server sessions — with the kinds the caller may
 * not read or the installation could not read reported beside the rows, never as an empty list. One row per entry; a tap
 * opens its detail and the command that digs in. An Effect UI island (`effect-ui/island.ts`): it reads through the page's
 * connection and the shell gives it a palette row and a panel kind (`effect-ui/islands.ts`). Every filter lives on this
 * instance's model, so two Activity panels never share one (AGENTS writing-plugins rule 7).
 */

/** What the panel asks the timeline for unless a filter says otherwise. */
const pageSize = 100

/** An input field present only when this panel's filter names it: the operation takes no explicit `undefined`. */
const optional = <Key extends keyof Schema.Schema.Type<typeof activityList.input>>(
  key: Key,
  value: Schema.Schema.Type<typeof activityList.input>[Key] | undefined,
) => (value === undefined ? {} : { [key]: value })

/** The window chips, in hours of lookback; `''` asks the kinds for everything they still keep. */
const sinceWindows = [
  { value: '', label: 'All' },
  { value: '30m', label: '30m' },
  { value: '2h', label: '2h' },
  { value: '7d', label: '7d' },
] as const

/** The minimum-level chips: `''` keeps info, warn drops info, error keeps only errors. */
const levels = [
  { value: '', label: 'All' },
  { value: 'warn', label: 'Warn' },
  { value: 'error', label: 'Error' },
] as const

/**
 * The panel's own URL parameters (`p.activity.since`, `.level`, `.kinds`, `.entry`): the window its chips name, the level,
 * the kinds it asks for (comma-separated) and the entry it has open, so a link, a reload and Back land on the same view.
 */
export const urlParams = PluginUrl.declare({
  since: Schema.optionalKey(Schema.String),
  level: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.String),
  entry: Schema.optionalKey(Schema.String),
})

const urlState = () => {
  const carried = PluginUrlState.current({ plugin: 'activity', params: urlParams })
  const kinds = carried['kinds'] ?? ''
  return { since: carried['since'] ?? '', level: carried['level'] ?? '', kinds: kinds === '' ? [] : kinds.split(','), entry: carried['entry'] ?? '' }
}

export const ActivityMessage = UiSchema.TaggedEnum({
  Loaded: { entries: Schema.Array(ActivityEntry), kinds: Schema.Array(KindReport) },
  ClickedSince: { since: Schema.String },
  ClickedLevel: { level: Schema.String },
  ToggledKind: { kind: Schema.String },
  ClickedEntry: { id: Schema.String },
  ClickedRetry: {},
  /** The address bar moved (Back or Forward): these filters and this open entry are the ones it names now. */
  FilteredByUrl: { since: Schema.String, level: Schema.String, kinds: Schema.Array(Schema.String), entry: Schema.String },
  Failed: { message: Schema.String },
})

/** The minimum level the chips name, or `undefined` for "info and up": the operation takes those two words only. */
const minimumLevel = (level: string): 'warn' | 'error' | undefined => (level === 'warn' ? 'warn' : level === 'error' ? 'error' : undefined)

/** `activity.list`: the merged timeline, narrowed by this panel's one window, level and kind set. */
export class LoadActivity extends Command.Service<LoadActivity>()('activity-island/LoadActivity', {
  args: { since: Schema.String, level: Schema.String, kinds: Schema.Array(Schema.String) },
  success: ActivityMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ since, level, kinds }: { readonly since: string; readonly level: string; readonly kinds: ReadonlyArray<string> }) =>
        client
          .invoke(activityList, {
            limit: pageSize,
            ...optional('since', since === '' ? undefined : since),
            ...optional('level', minimumLevel(level)),
            ...optional('kinds', kinds.length === 0 ? undefined : [...kinds]),
          })
          .pipe(
            Effect.match({
              onSuccess: result => ActivityMessage.Loaded({ entries: result.entries, kinds: result.kinds }),
              onFailure: error => ActivityMessage.Failed({ message: describeError(error) }),
            }),
          )
    }),
  )
}

const styles = {
  /** The whole row is the tap target: 44 px on a phone, and the keyboard reaches it as one button. */
  rowButton: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    width: '100%',
    minHeight: '44px',
    paddingBlock: 1,
    paddingInline: 2,
    borderWidth: 0,
    borderStyle: 'none',
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    textAlign: 'left',
    cursor: 'pointer',
    overflowWrap: 'anywhere',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineOffset: '-2px' },
    phone: { flexWrap: 'wrap', paddingInline: 1.5, rowGap: 0.5 },
  }),
  item: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  at: css.class({ color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', flexShrink: 0 }),
  // A phone puts the title on its own line under the moment and the kind: three nowrap facts do not share 390 px.
  title: css.class({ flex: '1 1 auto', minWidth: '0px', fontSize: 'md', phone: { flexBasis: '100%', order: 1 } }),
  detail: css.class({ margin: 0, paddingInline: 2, paddingBottom: 1.25, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  inspect: css.class({
    display: 'block',
    margin: 0,
    marginInline: 2,
    marginBottom: 1.25,
    paddingBlock: 0.75,
    paddingInline: 1,
    backgroundColor: 'bg-code',
    borderRadius: 'md',
    fontFamily: 'mono',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
  }),
  reports: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }),
}

const ActivityModel = Schema.Struct({
  entries: Schema.Array(ActivityEntry),
  /** What each requested kind answered: `ok`, `unavailable`, `failed` or `withheld`, with its message. */
  kinds: Schema.Array(KindReport),
  /** Every kind this installation fans out over, from the first unfiltered read: the chips never shrink to the filter. */
  catalog: Schema.Array(Schema.String),
  /** `''` (everything the kinds keep), `30m`, `2h` or `7d`. */
  since: Schema.String,
  /** `''` (info and up), `warn` or `error`. */
  level: Schema.String,
  /** The kinds the panel asks for; empty asks for every configured kind. */
  kindsFilter: Schema.Array(Schema.String),
  /** The entry whose detail is open; `''` when every row is collapsed. */
  expanded: Schema.String,
  error: Schema.String,
})

type ActivityModel = typeof ActivityModel.Type
type ActivityRow = typeof ActivityEntry.Type
type KindRow = typeof KindReport.Type

const ActivityDef = Html.component({ name: 'Activity', model: ActivityModel, message: ActivityMessage, events: IslandEvents })

/** `2026-11-26 18:02` in UTC: the same moment in every reader's browser, short enough for a phone's one line. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const toggle = (values: ReadonlyArray<string>, value: string): ReadonlyArray<string> =>
  values.includes(value) ? values.filter(each => each !== value) : [...values, value]

/** One chip: pressed when it is this instance's current value. */
const Chip = ActivityDef.fragment(
  (
    h,
    options: {
      readonly label: string
      readonly attribute: string
      readonly value: string
      readonly selected: boolean
      readonly onPress: typeof ActivityMessage.Type
    },
  ) =>
    Button(h, { props: { type: 'button' }, onPress: options.onPress })
      .attr(options.attribute, options.value)
      .attr('aria-pressed', String(options.selected))
      .class(panelClasses.segment)
      .children(options.label),
)

/**
 * Consecutive entries that say the same thing (one kind, one level, one title): one row with their count, and every
 * entry's id, newest first. The ids are what makes a link to one entry of the fold resolve: an entry folded into a row
 * keeps naming it, even once newer ones arrive in front.
 */
interface ActivityRun {
  readonly row: ActivityRow
  readonly ids: ReadonlyArray<string>
}

const runs = (entries: ReadonlyArray<ActivityRow>): ReadonlyArray<ActivityRun> =>
  entries.reduce<Array<ActivityRun>>((grouped, row) => {
    const last = grouped.at(-1)
    if (last !== undefined && last.row.kind === row.kind && last.row.level === row.level && last.row.title === row.title) {
      grouped[grouped.length - 1] = { row: last.row, ids: [...last.ids, row.id] }
      return grouped
    }
    grouped.push({ row, ids: [row.id] })
    return grouped
  }, [])

/**
 * One row: the moment, the kind and the title, and how many times in a row it happened; a tap opens the newest one's
 * detail. A folded row answers to the entry the address bar names when it is one of them, so reloading a link that names
 * an older entry of the fold opens the row that holds it instead of nothing.
 */
const entryRow = ActivityDef.fragment((h, model: ActivityModel, run: ActivityRun) => {
  const row = run.row
  const named = run.ids.includes(model.expanded) ? model.expanded : ''
  const names = named === '' ? row.id : named
  const open = named !== ''
  return h.li
    .key(names)
    .attr('data-activity', row.id)
    .attr('data-activity-level', row.level)
    .class(styles.item)
    .children(
      Button(h, { props: { type: 'button' }, onPress: ActivityMessage.ClickedEntry({ id: open ? '' : row.id }) })
        .attr('data-activity-toggle', names)
        .attr('aria-expanded', String(open))
        .class(styles.rowButton)
        .children(
          h.span.class(styles.at).children(moment(row.at)),
          h.span
            .attr('data-activity-kind', row.kind)
            .class(row.level === 'error' ? panelClasses.chipDanger : row.level === 'warn' ? panelClasses.chipWarning : panelClasses.chip)
            .children(row.kind),
          h.span.attr('data-activity-title', '').class(styles.title).children(row.title),
          run.ids.length === 1 ? null : h.span.attr('data-activity-repeat', String(run.ids.length)).class(panelClasses.chip).children(`×${run.ids.length}`),
        ),
      ...(open
        ? [
            ...(row.detail === null ? [] : [h.p.attr('data-activity-detail', '').class(styles.detail).children(row.detail)]),
            ...(row.inspect === null ? [] : [h.code.attr('data-activity-inspect', '').class(styles.inspect).children(row.inspect)]),
          ]
        : []),
    )
})

/** A kind that could not be read, or that the caller may not read: one line with its message, always drawn. */
const kindReport = ActivityDef.fragment((h, report: KindRow) =>
  h.li
    .key(report.kind)
    .attr('data-kind-report', report.kind)
    .attr('data-kind-state', report.state)
    .class(panelClasses.note)
    .children(`${report.kind}: ${report.state}${report.message === null ? '' : ` — ${report.message}`}`),
)

/** The filter bar: window, minimum level and kind chips, wrapping to as many lines as 390 px needs. */
const filterBar = ActivityDef.fragment((h, model: ActivityModel) =>
  h.div
    .attr('data-activity-filters', '')
    .class(panelClasses.toolbar)
    .children(
      h.div
        .attr('data-filter-group', 'since')
        .class(panelClasses.filter)
        .children(
          h.span.class(panelClasses.filterLabel).children('Since'),
          h.div.class(panelClasses.segmented).children(
            ...sinceWindows.map(window =>
              Chip(h, {
                label: window.label,
                attribute: 'data-filter-since',
                value: window.value,
                selected: model.since === window.value,
                onPress: ActivityMessage.ClickedSince({ since: window.value }),
              }),
            ),
          ),
        ),
      h.div
        .attr('data-filter-group', 'level')
        .class(panelClasses.filter)
        .children(
          h.span.class(panelClasses.filterLabel).children('Level'),
          h.div.class(panelClasses.segmented).children(
            ...levels.map(level =>
              Chip(h, {
                label: level.label,
                attribute: 'data-filter-level',
                value: level.value,
                selected: model.level === level.value,
                onPress: ActivityMessage.ClickedLevel({ level: level.value }),
              }),
            ),
          ),
        ),
      h.div
        .attr('data-filter-group', 'kinds')
        .class(panelClasses.filter)
        .children(
          h.span.class(panelClasses.filterLabel).children('Kinds'),
          h.div.class(panelClasses.segmented).children(
            ...model.catalog.map(kind =>
              Chip(h, {
                label: kind,
                attribute: 'data-filter-kind',
                value: kind,
                selected: model.kindsFilter.includes(kind),
                onPress: ActivityMessage.ToggledKind({ kind }),
              }),
            ),
          ),
        ),
    ),
)

const load = (model: ActivityModel) => LoadActivity.make({ since: model.since, level: model.level, kinds: [...model.kindsFilter] })

export const ActivityNoDeps = ActivityDef.make({
  init: $ => {
    // A link names the window, the level, the kinds and the open entry: the panel reads exactly those.
    const url = urlState()
    const kindsFilter = [...url.kinds]
    return $.set({
      entries: [],
      kinds: [],
      catalog: [],
      since: url.since,
      level: url.level,
      kindsFilter,
      expanded: url.entry,
      error: '',
    }).run(LoadActivity.make({ since: url.since, level: url.level, kinds: kindsFilter }))
  },
  update: {
    // A filter change asks again from this instance's own model: the answer carries the kinds' states for it.
    Loaded: ($, { entries, kinds }) =>
      $.evolve({ entries, kinds, error: '', catalog: $.model.kindsFilter.length === 0 ? kinds.map(kind => kind.kind) : $.model.catalog }),
    ClickedSince: ($, { since }) => {
      PluginUrlState.write({ plugin: 'activity', values: { since } })
      return $.evolve({ since, expanded: '', error: '' }).run(load({ ...$.model, since }))
    },
    ClickedLevel: ($, { level }) => {
      PluginUrlState.write({ plugin: 'activity', values: { level } })
      return $.evolve({ level, expanded: '', error: '' }).run(load({ ...$.model, level }))
    },
    ToggledKind: ($, { kind }) => {
      const kindsFilter = toggle($.model.kindsFilter, kind)
      PluginUrlState.write({ plugin: 'activity', values: { kinds: kindsFilter.join(',') } })
      return $.evolve({ kindsFilter: [...kindsFilter], expanded: '', error: '' }).run(load({ ...$.model, kindsFilter }))
    },
    ClickedEntry: ($, { id }) => {
      PluginUrlState.write({ plugin: 'activity', values: { entry: id } })
      return $.evolve({ expanded: id })
    },
    ClickedRetry: $ => $.evolve({ error: '' }).run(load($.model)),
    FilteredByUrl: ($, { since, level, kinds, entry }) => {
      const kindsFilter = [...kinds]
      return $.evolve({ since, level, kindsFilter, expanded: entry, error: '' }).run(load({ ...$.model, since, level, kindsFilter }))
    },
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  subscriptions: () => [
    // The chips and the open entry are what a link carries, so Back and Forward are those choices again.
    Subscription.make(
      'activityUrl',
      PluginUrlState.changes.pipe(
        Stream.map(() => {
          const url = urlState()
          return ActivityMessage.FilteredByUrl({ since: url.since, level: url.level, kinds: [...url.kinds], entry: url.entry })
        }),
      ),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'activity-panel')
      .attr('data-panel-page', '')
      .class(panelClasses.page)
      .children(
        PanelParts.header(h, { title: 'Activity', subtitle: 'Runs, decisions, traces and failures across this installation, newest first.' }),
        model.error === '' ? h.p.attr('id', 'activity-error') : PanelParts.error(h, { message: model.error, id: 'activity-error' }),
        model.error !== '' || model.kinds.some(kind => kind.state === 'failed')
          ? Button(h, { props: { type: 'button' }, onPress: ActivityMessage.ClickedRetry() })
              .attr('id', 'activity-retry')
              .class(buttonClasses.secondarySm)
              .children('Retry')
          : [],
        filterBar(h, model),
        // A kind that is unavailable, failed or withheld says so in one line: a reader never mistakes it for "nothing happened".
        model.kinds.some(kind => kind.state !== 'ok')
          ? h.ul
              .attr('data-kind-reports', '')
              .class(styles.reports)
              .children(...model.kinds.filter(kind => kind.state !== 'ok').map(kind => kindReport(h, kind)))
          : [],
        model.entries.length === 0
          ? // A failed read, or a kind that could not be read, knows nothing about the timeline: the alert or the kind line says
            // why, and no empty state claims there is none.
            model.error !== '' || model.kinds.some(kind => kind.state !== 'ok')
            ? []
            : h.div.attr('id', 'activity-empty').children(
                PanelParts.empty(h, {
                  icon: panelIcons.clock,
                  title: 'No activity in this window',
                  text: 'Widen the window, lower the level, or clear the kind filter.',
                }),
              )
          : h.ul
              .attr('id', 'activity-list')
              .class(panelClasses.list)
              .children(...runs(model.entries).map(run => entryRow(h, model, run))),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ActivityEvents = IslandEvents

/** Activity on Effect UI: its one Command reads the timeline through the page's connection. */
export const Activity = ActivityNoDeps.pipe(Component.provide([LoadActivity.layer]))

export default { component: Activity, events: ActivityEvents, urlParams } satisfies IslandModule
