import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { Effect, Schema, Stream } from 'effect'
import {
  counts,
  extended,
  type Filters,
  type GraphLane,
  type GraphNode,
  group,
  kindFilters,
  lanes,
  type NamedRow,
  onlyFilters,
  OperationPlan,
  OperationRow,
  OperationsListing,
  type OperationGroup,
  unprovided,
} from '../operations-view.ts'

/**
 * The Operations panel: the live registry laid out as an API reference (Swagger UI, Stripe's API docs), one folding
 * section per namespace with its count, one row per operation with its kind as a method badge, its name, its description
 * and who implements it, and the plan opening inline under its row as a table or as a graph (the GitHub Actions run
 * graph; Chrome DevTools' Styles pane for the winner and the overridden ones). It reads `operations.list` and
 * `operations.explain`, nothing else. Search, the kind and Extended / Unresolved filters and Table | Graph are this
 * panel's URL state (`p.compositions.<panel>.*`), so a link or a reload reopens it as it was.
 */

const views = ['table', 'graph'] as const

const pick = <T extends string>(words: ReadonlyArray<T>, value: string): T | undefined => words.find(word => word === value)

export const operationsUrl = PanelUrl.make({
  plugin: 'compositions',
  fields: { query: Schema.String, kind: Schema.String, only: Schema.String, view: Schema.String },
  defaults: { query: '', kind: '', only: '', view: 'table' },
})

const PlanState = Schema.Union([
  Schema.TaggedStruct('Reading', {}),
  Schema.TaggedStruct('Read', { plan: OperationPlan }),
  Schema.TaggedStruct('Unread', { message: Schema.String }),
])
type PlanState = typeof PlanState.Type

export const OperationsMessage = UiSchema.TaggedEnum({
  ReadUrl: { query: Schema.String, kind: Schema.String, only: Schema.String, view: Schema.String },
  /** `focus`: the operation the panel was opened on (its `operation` param), filtered to and its plan open. */
  Loaded: { operations: Schema.Array(OperationRow), focus: Schema.optionalKey(Schema.String) },
  LoadFailed: { message: Schema.String },
  ClickedRetry: {},
  TypedQuery: { value: Schema.String },
  PickedKind: { value: Schema.String },
  PickedOnly: { value: Schema.String },
  PickedView: { value: Schema.String },
  ClickedNamespace: { namespace: Schema.String },
  ClickedOperation: { id: Schema.String },
  Explained: { id: Schema.String, plan: OperationPlan },
  ExplainFailed: { id: Schema.String, message: Schema.String },
  ClickedRetryPlan: { id: Schema.String },
  PressedEscape: {},
  ClickedNode: { plugin: Schema.String },
})

/** `operations.list`: the live registry of the current generation, as this caller resolves it. */
export class LoadOperations extends Command.Service<LoadOperations>()('operations-island/Load', {
  args: {},
  success: OperationsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const focus = (yield* IslandParams)['operation'] ?? ''

      return () =>
        client.invokeById('operations.list', {}).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(OperationsListing)),
          Effect.match({
            onSuccess: listing => OperationsMessage.Loaded(focus === '' ? { operations: listing.operations } : { operations: listing.operations, focus }),
            onFailure: error => OperationsMessage.LoadFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `operations.explain`: one operation's plan, read the first time its row opens. */
export class ExplainOperation extends Command.Service<ExplainOperation>()('operations-island/Explain', {
  args: { id: Schema.String },
  success: OperationsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invokeById('operations.explain', { operation: id }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(OperationPlan)),
          Effect.match({
            onSuccess: plan => OperationsMessage.Explained({ id, plan }),
            onFailure: error => OperationsMessage.ExplainFailed({ id, message: `${id}: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

const OperationsModel = Schema.Struct({
  /** `null` while the first read is in flight: no count and no empty state claims anything before it answers. */
  operations: Schema.NullOr(Schema.Array(OperationRow)),
  error: Schema.String,
  query: Schema.String,
  kind: Schema.Literals(kindFilters),
  only: Schema.Literals(onlyFilters),
  view: Schema.Literals(views),
  /** Namespaces a person unfolded; a filter unfolds every group that matches. */
  expanded: Schema.Array(Schema.String),
  /** Operations whose plan is open under their row. */
  open: Schema.Array(Schema.String),
  plans: Schema.Record(Schema.String, PlanState),
})
type OperationsModel = typeof OperationsModel.Type

const OperationsDef = Html.component({ name: 'Operations', model: OperationsModel, message: OperationsMessage, events: IslandEvents })

const mono = { fontFamily: 'mono', overflowWrap: 'anywhere' } as const
const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
const badgeBase = {
  boxSizing: 'border-box',
  paddingInline: 0.75,
  borderRadius: 'xs',
  fontSize: 'xs',
  fontWeight: 'semibold',
  $raw: { lineHeight: '20px' },
  textAlign: 'center',
} as const

const styles = {
  /** In a narrow pane each filter has its own line, which scrolls sideways by itself. */
  kinds: css.class({
    display: 'contents',
    paneNarrow: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr)',
      gap: 1,
      minWidth: 0,
      maxWidth: '100%',
      '& > [role="group"]': { flexWrap: 'nowrap', maxWidth: '100%', overflowX: 'auto' },
      '& > [role="group"] > button': { flex: 'none' },
    },
  }),
  groups: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0 }),
  group: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  groupHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '36px',
    paddingInline: 1.5,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  chevron: css.class({
    width: 0,
    height: 0,
    borderBlock: '4px solid transparent',
    borderInlineStart: '5px solid',
    borderInlineStartColor: 'fg-subtle',
    transitionProperty: 'transform',
    transitionDuration: 'fast',
    '[aria-expanded="true"] > &': { transform: 'rotate(90deg)' },
  }),
  namespace: css.class({ fontWeight: 'semibold' }),
  ops: css.class({ listStyle: 'none', margin: 0, padding: 0, borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' }),
  opItem: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  op: css.class({
    display: 'grid',
    gridTemplateColumns: '76px minmax(120px, max-content) minmax(0, 1fr) auto',
    alignItems: 'center',
    gap: 1.5,
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '36px',
    paddingInline: 1.5,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-muted' },
    phone: { minHeight: 'tap', gridTemplateColumns: '76px minmax(0, 1fr) auto' },
    touch: { minHeight: 'tap' },
  }),
  badge: css.class(badgeBase, { backgroundColor: 'bg-muted', color: 'fg' }),
  badgeQuery: css.class(badgeBase, { backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  badgeMutation: css.class(badgeBase, { backgroundColor: 'warning-subtle', color: 'warning-ink' }),
  badgeStream: css.class(badgeBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  name: css.class(ellipsis, { fontFamily: 'mono', fontSize: 'sm' }),
  desc: css.class(ellipsis, { color: 'fg-muted', fontSize: 'sm', phone: { display: 'none' } }),
  aside: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 'xs', whiteSpace: 'nowrap', color: 'fg-muted' }),
  unresolved: css.class({ margin: 0, color: 'danger-ink' }),
  muted: css.class({ margin: 0, color: 'fg-muted' }),
  plan: css.class({
    containerType: 'inline-size',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1.25,
    paddingInlineStart: '100px',
    paddingInlineEnd: '12px',
    // A graph uses the row's whole width; a table lines up under the operation's name.
    '&:has(> [data-graph])': { paddingInlineStart: '12px' },
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    fontSize: 'xs',
    phone: { paddingInlineStart: '12px' },
  }),
  stack: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75 }),
  planHead: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  table: css.class({
    borderCollapse: 'collapse',
    width: '100%',
    '& th': { color: 'fg-subtle', fontWeight: 'medium', textAlign: 'start' },
    '& th, & td': {
      paddingBlock: 0.5,
      paddingInlineEnd: '12px',
      borderBottomWidth: '1px',
      borderBottomStyle: 'solid',
      borderBottomColor: 'border',
      verticalAlign: 'top',
    },
  }),
  phase: css.class({ whiteSpace: 'nowrap' }),
  mono: css.class(mono),
  graph: css.class({ overflowX: 'auto', paddingBlock: 0.5 }),
  lanes: css.class({
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    alignItems: 'flex-start',
    gap: 3,
    paneNarrow: { flexDirection: 'column', alignItems: 'stretch' },
  }),
  lane: css.class({
    display: 'flex',
    flex: '1 0 132px',
    maxWidth: '200px',
    flexDirection: 'column',
    gap: 0.75,
    minWidth: 0,
    '&[data-phase="skipped"]': {
      paddingInlineStart: '14px',
      borderInlineStartWidth: '1px',
      borderInlineStartStyle: 'dashed',
      borderInlineStartColor: 'border-strong',
    },
    paneNarrow: { flex: 'none', maxWidth: 'none' },
  }),
  laneHead: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    height: '20px',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontWeight: 'medium',
  }),
  laneNote: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
  nodes: css.class({ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }),
  node: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 'px',
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '44px',
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '[data-phase="admit"] &': { borderInlineStartWidth: '3px', borderInlineStartColor: 'warning-ink' },
    '&[data-state="wins"]': { borderWidth: '2px', borderColor: 'accent' },
    '&[data-state="shadowed"], &[data-state="skipped"]': { borderStyle: 'dashed', backgroundColor: 'transparent', color: 'fg-muted' },
  }),
  nodeHead: css.class({ display: 'flex', alignItems: 'baseline', gap: 0.75, minWidth: 0 }),
  nodeIndex: css.class({ color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  nodeName: css.class(ellipsis, { flex: 1, minWidth: 0, fontFamily: 'mono', fontSize: 'xs', '[data-state="shadowed"] &': { textDecoration: 'line-through' } }),
  nodeTag: css.class({
    paddingInline: 0.5,
    borderRadius: 'xs',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'semibold',
    $raw: { lineHeight: '16px' },
  }),
  nodePlugin: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  nodeReason: css.class(ellipsis, { color: 'fg-subtle', fontSize: 'xs' }),
  shadowed: css.class({
    '& > summary': { color: 'fg-muted', fontSize: 'xs', cursor: 'pointer', $raw: { lineHeight: '24px' }, phone: { $raw: { lineHeight: '44px' } } },
  }),
}

const badgeClasses = new Map(
  Object.entries({ query: styles.badgeQuery, mutation: styles.badgeMutation, stream: styles.badgeStream, subscription: styles.badgeStream }),
)

const badgeClass = (kind: string): string => badgeClasses.get(kind) ?? styles.badge

const badgeWords = new Map(Object.entries({ query: 'Query', mutation: 'Mutation', stream: 'Stream', subscription: 'Sub' }))

const filtering = (model: OperationsModel): boolean => model.query.trim() !== '' || model.kind !== '' || model.only !== ''

const filtersOf = (model: OperationsModel): Filters => ({ query: model.query, kind: model.kind, only: model.only })

const toggled = (list: ReadonlyArray<string>, value: string): ReadonlyArray<string> =>
  list.includes(value) ? list.filter(each => each !== value) : [...list, value]

const stateWords = new Map(Object.entries({ wins: 'wins', shadowed: 'shadowed', skipped: 'skipped' }))

/** One contribution as a card: pressing it opens its plugin's page beside this panel. */
const nodeView = OperationsDef.fragment((h, each: GraphNode) =>
  h.li.key(each.contribution).children(
    h.button
      .attr('type', 'button')
      .attr('data-node', each.contribution)
      .attr('data-state', each.state)
      .attr('data-plugin', each.plugin)
      .attr('data-tip', [each.contribution, each.reason, `Open ${each.plugin}`].filter(Boolean).join('\n'))
      .class(styles.node)
      .on('click', OperationsMessage.ClickedNode({ plugin: each.plugin }))
      .children(
        h.span
          .class(styles.nodeHead)
          .children(
            each.index === null ? [] : h.span.class(styles.nodeIndex).children(String(each.index)),
            h.span.class(styles.nodeName).children(each.name),
            stateWords.has(each.state) ? h.span.class(styles.nodeTag).children(stateWords.get(each.state) ?? '') : [],
          ),
        h.span.class(styles.nodePlugin).children(each.plugin),
        each.reason === '' ? [] : h.span.class(styles.nodeReason).children(each.reason),
      ),
  ),
)

const laneView = OperationsDef.fragment((h, lane: GraphLane) => {
  const shown = lane.nodes.filter(each => each.state !== 'shadowed')
  const shadowed = lane.nodes.filter(each => each.state === 'shadowed')
  return h.li
    .key(lane.phase)
    .attr('data-lane', lane.phase)
    .attr('data-phase', lane.phase)
    .class(styles.lane)
    .children(
      h.div
        .attr('data-tip', lane.role)
        .class(styles.laneHead)
        .children(h.span.children(lane.phase), h.span.class(panelClasses.chip).children(String(shown.length))),
      // The rule itself (`Deny > Ask > Defer > Allow`) under the guards' header; the kernel's full sentence on hover.
      lane.note === ''
        ? []
        : h.p
            .attr('data-tip', lane.note)
            .class(styles.laneNote)
            .children(lane.note.replace(/^verdicts combine as /u, '')),
      h.ol.class(styles.nodes).children(shown.map(each => nodeView(h, each))),
      shadowed.length === 0
        ? []
        : h.details
            .class(styles.shadowed)
            .children(h.summary.children(`+${String(shadowed.length)} shadowed`), h.ol.class(styles.nodes).children(shadowed.map(each => nodeView(h, each)))),
    )
})

const graphView = OperationsDef.fragment((h, plan: OperationPlan) =>
  h.div
    .attr('role', 'group')
    .attr('aria-label', `Plan of ${plan.operationId}`)
    .attr('data-graph', plan.operationId)
    .class(styles.graph)
    .children(h.ol.class(styles.lanes).children(lanes(plan).map(lane => laneView(h, lane)))),
)

const tableView = OperationsDef.fragment((h, plan: OperationPlan) =>
  h.div.class(styles.stack).children(
    h.table
      .attr('data-plan-table', plan.operationId)
      .class(styles.table)
      .children(
        h.tr.children(h.th.children('Phase'), h.th.children('Contribution'), h.th.children('Placed by')),
        plan.steps.map(step =>
          h.tr
            .key(`${step.phase}:${step.contribution}`)
            .children(
              h.td.class(styles.phase).children(step.phase),
              h.td.class(styles.mono).children(step.contribution),
              h.td.class(styles.muted).children(step.placedBy.join(', ')),
            ),
        ),
      ),
    h.p.class(styles.muted).children(`Winning implementation: ${plan.impl.winner}`),
    plan.impl.shadowed.map(lost => h.p.key(`shadowed:${lost.contribution}`).class(styles.muted).children(`Shadowed ${lost.contribution}: ${lost.lostBecause}`)),
    plan.skipped.map(skipped => h.p.key(`skipped:${skipped.contribution}`).class(styles.muted).children(`Skipped ${skipped.contribution}: ${skipped.why}`)),
  ),
)

/** One operation's plan under its row: reading, failed (a seam with no provider is muted, never red), or drawn. */
const planView = OperationsDef.fragment((h, model: OperationsModel, row: NamedRow) => {
  const state: PlanState = model.plans[row.id] ?? { _tag: 'Reading' }
  const seam = unprovided(row)
  const graphed = state._tag === 'Read' && state.plan.steps.length > 0 && model.view === 'graph'
  const box = h.div.attr('data-plan', row.id).class(styles.plan)
  if (state._tag === 'Reading')
    return box.children(PanelParts.loading(h, { label: 'Reading the plan…', rows: 2, marker: 'data-plan-loading' }))
  if (state._tag === 'Unread')
    return box.children(
      h.p.class(seam ? styles.muted : styles.unresolved).children(state.message),
      Button(h, { props: { type: 'button' }, onPress: OperationsMessage.ClickedRetryPlan({ id: row.id }) })
        .attr('data-plan-retry', row.id)
        .class(buttonClasses.secondarySm)
        .children('Retry'),
    )
  const plan = state.plan
  const facts = h.p
    .class(styles.muted)
    .children(`Generation ${String(plan.generation)} · ${plan.direct ? 'compiles to its implementation' : `${String(plan.steps.length)} steps`}`)
  if (plan.steps.length === 0)
    return box.children(
      h.div.class(styles.planHead).children(facts),
      h.p
        .attr('data-plan-empty', row.id)
        .class(seam ? styles.muted : styles.unresolved)
        .children(seam ? 'No provider is enabled for this seam.' : 'Nothing implements this operation.'),
    )
  return box.children(
    h.div.class(styles.planHead).children(
      facts,
      PanelParts.segmented(h, {
        label: 'Show the plan as',
        value: model.view,
        options: [
          { value: 'table', label: 'Table' },
          { value: 'graph', label: 'Graph' },
        ],
        onPick: value => OperationsMessage.PickedView({ value }),
        marker: 'data-plan-view',
      }),
    ),
    graphed ? graphView(h, plan) : tableView(h, plan),
  )
})

const rowView = OperationsDef.fragment((h, model: OperationsModel, row: NamedRow) => {
  const open = model.open.includes(row.id)
  return h.li
    .key(row.id)
    .attr('data-operation', row.id)
    .class(styles.opItem)
    .children(
      h.button
        .attr('type', 'button')
        .attr('aria-expanded', String(open))
        .attr('data-tip', row.id)
        .class(styles.op)
        .on('click', OperationsMessage.ClickedOperation({ id: row.id }))
        .children(
          h.span
            .attr('data-kind', row.kind)
            .class(badgeClass(row.kind))
            .children(badgeWords.get(row.kind) ?? row.kind),
          h.span.class(styles.name).children(row.name),
          h.span.class(styles.desc).children(row.description),
          h.span.class(styles.aside).children(
            unprovided(row)
              ? h.span.attr('data-row-state', 'unprovided').children('seam · no provider enabled')
              : row.unresolved !== null
                ? h.span.attr('data-row-state', 'unresolved').class(styles.unresolved).children('unresolved')
                : h.span.children(row.implementedBy ?? ''),
            extended(row)
              ? h.span
                  .attr('data-extended', row.id)
                  .class(panelClasses.chip)
                  .children(`+${String(row.contributions - 1)}`)
              : [],
          ),
        ),
      open ? planView(h, model, row) : [],
    )
})

const sectionView = OperationsDef.fragment((h, model: OperationsModel, entry: OperationGroup) => {
  const open = filtering(model) || model.expanded.includes(entry.namespace)
  return h.section
    .key(entry.namespace)
    .attr('data-namespace', entry.namespace)
    .class(styles.group)
    .children(
      h.button
        .attr('type', 'button')
        .attr('aria-expanded', String(open))
        .class(styles.groupHead)
        .on('click', OperationsMessage.ClickedNamespace({ namespace: entry.namespace }))
        .children(
          h.span.attr('aria-hidden', 'true').class(styles.chevron),
          h.span.class(styles.namespace).children(entry.namespace),
          h.span.class(panelClasses.chip).children(String(entry.rows.length)),
        ),
      open
        ? h.ol
            .attr('data-namespace-rows', entry.namespace)
            .class(styles.ops)
            .children(entry.rows.map(row => rowView(h, model, row)))
        : [],
    )
})

const listView = OperationsDef.fragment((h, model: OperationsModel, operations: ReadonlyArray<OperationRow>) => {
  const groups = group(operations, filtersOf(model))
  return groups.length === 0
    ? PanelParts.empty(h, { icon: panelIcons.list, title: 'No operation matches the filters.', marker: 'data-operations-empty' })
    : h.div
        .attr('id', 'operations')
        .attr('aria-live', 'polite')
        .class(`${panelClasses.list} ${styles.groups}`)
        .children(groups.map(entry => sectionView(h, model, entry)))
})

const toolbarView = OperationsDef.fragment((h, model: OperationsModel, operations: ReadonlyArray<OperationRow>) => {
  const total = counts(operations)
  return h.div.class(panelClasses.toolbar).children(
    h.input
      .attr('type', 'search')
      .attr('id', 'operations-filter')
      .attr('aria-label', 'Filter operations')
      .attr('autocomplete', 'off')
      .attr('placeholder', 'Filter by name or description')
      .class(panelClasses.search)
      .value(model.query)
      .on('input', ({ value }) => OperationsMessage.TypedQuery({ value })),
    h.div.class(styles.kinds).children(
      PanelParts.segmented(h, {
        label: 'Kind',
        value: model.kind,
        options: [
          { value: '', label: `All ${String(total.all)}` },
          ...[
            { value: 'query', word: 'Queries', count: total.query },
            { value: 'mutation', word: 'Mutations', count: total.mutation },
            { value: 'stream', word: 'Streams', count: total.stream },
            { value: 'subscription', word: 'Subscriptions', count: total.subscription },
          ].flatMap(option => (option.count > 0 ? [{ value: option.value, label: `${option.word} ${String(option.count)}` }] : [])),
        ],
        onPick: value => OperationsMessage.PickedKind({ value }),
        marker: 'data-operations-kind',
      }),
      PanelParts.segmented(h, {
        label: 'Extended or unresolved',
        value: model.only,
        options: [
          { value: '', label: 'Any' },
          { value: 'extended', label: `Extended ${String(total.extended)}` },
          ...(total.unresolved > 0 ? [{ value: 'unresolved', label: `Unresolved ${String(total.unresolved)}` }] : []),
        ],
        onPick: value => OperationsMessage.PickedOnly({ value }),
        marker: 'data-operations-only',
      }),
    ),
  )
})

const shownCount = (model: OperationsModel): number | undefined =>
  model.operations === null ? undefined : group(model.operations, filtersOf(model)).reduce((sum, entry) => sum + entry.rows.length, 0)

/** The URL's words as the model holds them: a word the panel does not know reads as its default. */
const fromUrl = (values: { readonly query: string; readonly kind: string; readonly only: string; readonly view: string }) => ({
  query: values.query,
  kind: pick(kindFilters, values.kind) ?? '',
  only: pick(onlyFilters, values.only) ?? '',
  view: pick(views, values.view) ?? 'table',
})

export const OperationsNoDeps = OperationsDef.make({
  init: $ =>
    $.set({
      operations: null,
      error: '',
      query: '',
      kind: '',
      only: '',
      view: 'table',
      expanded: [],
      open: [],
      plans: {},
    }).run(
      operationsUrl.load(values => OperationsMessage.ReadUrl(values)),
      LoadOperations.make(),
    ),
  update: {
    ReadUrl: ($, values) => $.evolve(fromUrl(values)),
    Loaded: ($, { operations, focus }) => {
      const loaded = $.evolve({ operations, error: '' })
      if (focus === undefined || !operations.some(operation => operation.id === focus)) return loaded
      return loaded.evolve({ query: focus, open: [focus], plans: { ...$.model.plans, [focus]: { _tag: 'Reading' } } }).run(ExplainOperation.make({ id: focus }))
    },
    LoadFailed: ($, { message }) => $.evolve({ error: message }),
    ClickedRetry: $ => $.evolve({ error: '' }).run(LoadOperations.make()),
    TypedQuery: ($, { value }) => $.evolve({ query: value }).run(operationsUrl.save({ query: value })),
    PickedKind: ($, { value }) => {
      const kind = pick(kindFilters, value) ?? ''
      return $.evolve({ kind }).run(operationsUrl.save({ kind }, 'push'))
    },
    PickedOnly: ($, { value }) => {
      const only = pick(onlyFilters, value) ?? ''
      return $.evolve({ only }).run(operationsUrl.save({ only }, 'push'))
    },
    PickedView: ($, { value }) => {
      const view = pick(views, value) ?? 'table'
      return $.evolve({ view }).run(operationsUrl.save({ view }, 'push'))
    },
    // While a filter is on every matching group is open, so a press on its head changes nothing.
    ClickedNamespace: ($, { namespace }) => (filtering($.model) ? $ : $.evolve({ expanded: toggled($.model.expanded, namespace) })),
    ClickedOperation: ($, { id }) => {
      const open = toggled($.model.open, id)
      return open.includes(id) && $.model.plans[id] === undefined
        ? $.evolve({ open, plans: { ...$.model.plans, [id]: { _tag: 'Reading' } } }).run(ExplainOperation.make({ id }))
        : $.evolve({ open })
    },
    Explained: ($, { id, plan }) => $.evolve({ plans: { ...$.model.plans, [id]: { _tag: 'Read', plan } } }),
    ExplainFailed: ($, { id, message }) => $.evolve({ plans: { ...$.model.plans, [id]: { _tag: 'Unread', message } } }),
    ClickedRetryPlan: ($, { id }) => $.evolve({ plans: { ...$.model.plans, [id]: { _tag: 'Reading' } } }).run(ExplainOperation.make({ id })),
    PressedEscape: $ => $.evolve({ open: [] }),
    ClickedNode: ($, { plugin }) => $.emit(IslandEvents.OpenPanel({ kind: 'plugin', params: { plugin }, beside: true })),
  },
  subscriptions: () => [
    // Back and Forward are the filters and the view again.
    Subscription.make('operationsUrl', operationsUrl.changes.pipe(Stream.map(values => OperationsMessage.ReadUrl(values)))),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'operations-panel')
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .on('keydown', ({ key }) => (key === 'Escape' && model.open.length > 0 ? OperationsMessage.PressedEscape() : undefined))
      .children(
        PanelParts.header(h, { title: 'Operations', count: shownCount(model) }),
        model.error !== ''
          ? PanelParts.error(h, {
              message: model.error,
              id: 'operations-error',
              recovery: 'Check that the server is running, then retry.',
              action: { label: 'Retry', onPress: OperationsMessage.ClickedRetry() },
            })
          : model.operations === null
            ? PanelParts.loading(h, { label: 'Reading the operations', marker: 'data-operations-loading' })
            : [toolbarView(h, model, model.operations), listView(h, model, model.operations)],
      ),
})

export const OperationsEvents = IslandEvents

/** The Operations panel on Effect UI: its two reads go through the page's connection. */
export const Operations = OperationsNoDeps.pipe(Component.provide([LoadOperations.layer, ExplainOperation.layer], { local: true }))

export default { component: Operations, events: OperationsEvents } satisfies IslandModule
