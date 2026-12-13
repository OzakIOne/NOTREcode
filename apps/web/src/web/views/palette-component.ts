import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { RevealListRow } from '@notrecode/web-plugin/keyboard-list'
import { SelectField } from '@notrecode/web-plugin/select-field'
import { Duration, Effect, Queue, Schema, Stream } from 'effect'
import { classes, inlineError, truncate } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { describeError } from '../errors.ts'
import { fuzzyMatches } from '../fuzzy.ts'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'
import { pageRegistry } from '../shell/page-registry.ts'
import { overlayStyles } from './overlay-styles.ts'
import { loadedShellActions, loadShellActions, PaletteContext } from './palette.ts'
import { commandsOnly, everything, objectPage, PaletteRows } from './palette-rows.ts'
import { PaletteScopes, ScopesRead } from './palette-scopes.ts'
import { RowObject } from './row-object.ts'
import { rowActions } from './row-actions.ts'
import { bindingOf, isApple, keyLabel, shortcutFor, type Shortcut } from './shortcuts-list.ts'
import { type BoundPaletteRow, WebCommands } from '../ui-control/commands.ts'
import { WebKeys } from '../ui-control/key-bindings.ts'
import { PaletteCommand } from '../ui-control/palette-command.ts'
import { PickOption, ToolCatalog } from './palette-tool-catalog.ts'
import { loadedPaletteTools, loadPaletteTools, PaletteTool, ToolForm, ToolResult } from './palette-tools.ts'
import { descriptionNodes, shapeControl } from '@notrecode/web-plugin/settings-form/controls'

/**
 * The command palette's body as an Effect UI component (`plans/30-effect-ui.md`, phase 3): the query, the rows and the
 * arrow keys' highlight, the `threads.search` hits, `tools.list` and a generated tool's form, call and result are its
 * own. The shell keeps whether it is open and what a command seeded it with (a query, a tool's form, a refusal), and
 * hears back the one row that ran: a shell action, a thread, or a human-only approval stays the shell's to run.
 */

export const PaletteProps = Schema.Struct({
  /** The query a command typed (`page.palette.open`), or empty. */
  query: Schema.String,
  /** The exposed operation whose form opens at once (`page.palette.tool`), or empty. */
  tool: Schema.String,
  /** Why the shell's last palette request was refused: shown until the person types. */
  error: Schema.String,
  context: PaletteContext,
  /** The focused row it opened on (`page.palette.forobject`, ⌘K on a row), or null. */
  object: Schema.NullOr(RowObject),
  /** Its actions are the whole list (Mod+.): the body opens on their page. */
  objectOnly: Schema.Boolean,
  /** Drawn as a phone's bottom sheet: the rows are the choices, so the query field waits for a tap instead of opening the keyboard. */
  sheet: Schema.Boolean,
})
export type PaletteProps = typeof PaletteProps.Type

export const PaletteMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Moved: { key: Schema.String },
  Ran: { command: PaletteCommand },
  Closed: {},
  /** A tab chosen by a click, a typed prefix, or Backspace in an empty field (back to Everything). */
  ScopeChosen: { scope: Schema.String },
  /** A prefix pressed (a `?` row, the hint line, the Prefixes button's `?`): the field takes the focus, then the prefix. */
  PrefixPicked: { prefix: Schema.String },
  /** A row that opens a nested page (`Change theme…`): its rows alone, under its title, with an empty field. */
  PageOpened: { page: Schema.String, title: Schema.String },
  ScopesFound: { query: Schema.String, read: ScopesRead },
  ToolsLoaded: { tools: Schema.Array(PaletteTool) },
  ActionsLoaded: {},
  RowsRead: { name: Schema.String, answer: Schema.Json },
  CommandsChanged: {},
  Failed: { message: Schema.String },
  /** Text typed in a field, read by the field's shape when the form moves on or runs. */
  ToolDrafted: { path: Schema.Array(Schema.String), text: Schema.String },
  /** A value a switch, a select, a picker or a list's Add set. */
  ToolSet: { path: Schema.Array(Schema.String), value: Schema.Json },
  ToolUnset: { path: Schema.Array(Schema.String) },
  /** A picker's rows, from the list its field names. */
  PicksRead: { field: Schema.String, options: Schema.Array(PickOption) },
  /** Escape in the form: the step before, or back to the rows from the first one. */
  ToolEscaped: {},
  ToolConfirmed: {},
  ToolSubmitted: {},
  ToolBack: {},
  ToolAnswered: { result: ToolResult },
  ToolFailed: { message: Schema.String },
  Focused: {},
})
export type PaletteMessage = typeof PaletteMessage.Type

/** What the palette tells the shell: the command the chosen row runs, by id, or that it closed. */
export const PaletteEvents = UiSchema.TaggedEnum({
  Ran: { command: PaletteCommand },
  Closed: {},
  /**
   * The highlight moved onto a row that shows what it would run (`PaletteRow.previews`, the theme quick pick): the page
   * paints that row's command at once, and saves nothing until Enter runs the row.
   */
  Previewed: { command: PaletteCommand },
  /** The highlight left the row that was previewing: the page goes back to what it had. */
  Unpreviewed: { command: PaletteCommand },
})

/** The shell actions' chunk (`shell-actions.ts`), shared with WebMCP: fetched once, the rows list them from then on. */
class LoadActions extends Command.Service<LoadActions>()('palette/LoadActions', { args: {}, success: PaletteMessage }) {
  static readonly layer = this.toLayer(Effect.succeed(() => loadShellActions.pipe(Effect.as(PaletteMessage.ActionsLoaded()))))
}

/**
 * Every open reads `tools.list` again, so an operation a plugin just exposed is a row without a page reload; the first
 * open fetches the form, call and render code with it.
 */
export class LoadTools extends Command.Service<LoadTools>()('palette/LoadTools', { args: {}, success: PaletteMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        loadPaletteTools.pipe(
          Effect.flatMap(body => body.list(client)),
          Effect.map(tools => PaletteMessage.ToolsLoaded({ tools })),
          Effect.catch(error => Effect.succeed(PaletteMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** One page command's row query (`PageCommand.rows`), read once per open when the query first names it. */
export class ReadRows extends Command.Service<ReadRows>()('palette/ReadRows', {
  args: { name: Schema.String, operation: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
  success: PaletteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return (rows: { readonly name: string; readonly operation: string; readonly input: Readonly<Record<string, Schema.Json>> }) =>
        client.invokeById(rows.operation, rows.input).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
          Effect.map(answer => PaletteMessage.RowsRead({ name: rows.name, answer })),
          Effect.catch(error => Effect.succeed(PaletteMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/**
 * The scopes' rows for a query (`palette-scopes.ts`): typing restarts the run, so the delay debounces and only the query
 * that rests for 150 ms reaches the kernel; the rows at rest (Recent threads) are read at once.
 */
export class ReadScopes extends Command.Service<ReadScopes>()('palette/ReadScopes', {
  args: { query: Schema.String, threadId: Schema.String },
  success: PaletteMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ query, threadId }: { readonly query: string; readonly threadId: string }) =>
        (query === '' ? Effect.void : Effect.sleep(Duration.millis(150))).pipe(
          Effect.andThen(PaletteScopes.read({ query, threadId })),
          Effect.provideService(KernelClient, client),
          Effect.map(read => PaletteMessage.ScopesFound({ query, read })),
          Effect.catch(error => Effect.succeed(PaletteMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** A picker's rows: the list operation its field names, read once when the form opens. */
export class ReadPicks extends Command.Service<ReadPicks>()('palette/ReadPicks', {
  args: {
    field: Schema.String,
    list: Schema.String,
    rows: Schema.optionalKey(Schema.String),
    value: Schema.optionalKey(Schema.String),
    label: Schema.optionalKey(Schema.String),
  },
  success: PaletteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({
        field,
        ...source
      }: {
        readonly field: string
        readonly list: string
        readonly rows?: string
        readonly value?: string
        readonly label?: string
      }) =>
        loadPaletteTools.pipe(
          Effect.flatMap(body => body.readPicks(client, source)),
          Effect.map(options => PaletteMessage.PicksRead({ field, options })),
        )
    }),
  )
}

/** A generated form's call: the operation by id, its output rendered with the exposure's `render` spec. */
export class RunTool extends Command.Service<RunTool>()('palette/RunTool', {
  args: { operation: Schema.String, input: Schema.Json },
  success: PaletteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ operation, input }: { readonly operation: string; readonly input: Schema.Json }) =>
        loadPaletteTools.pipe(
          Effect.flatMap(body => body.answer(client, { _tag: 'RunTool', operation, input })),
          Effect.map(answer =>
            answer._tag === 'Tool'
              ? PaletteMessage.ToolAnswered({ result: answer.result })
              : PaletteMessage.ToolFailed({ message: answer._tag === 'Failed' ? answer.message : answer.state }),
          ),
          Effect.catch(error => Effect.succeed(PaletteMessage.ToolFailed({ message: describeError(error) }))),
        )
    }),
  )
}

const PaletteInput = Html.ref('PaletteInput', 'input')
/** The form's Run: disabled while it runs, which drops the focus, so the answer hands it back (Escape stays the palette's). */
const ToolRun = Html.ref('ToolRun', 'button')

/** A form a row filled completely: Run takes the focus, so the Enter after the pick runs it. */
const FocusRun = Mount.make('PaletteFocusRun', { args: {} }, (element: Element) =>
  Effect.sync(() => {
    // Mounted on the step's fields: Run sits in the form's action bar beside them.
    const target = (element.closest('form') ?? element).querySelector('#tool-run')
    if (target instanceof HTMLElement) target.focus()
  }),
)

/**
 * A form takes the focus on its first field as it appears, and a step-by-step form on each new step's: the row that
 * opened it was chosen from the query field.
 */
export const FocusFirstField = Mount.make('PaletteFocusFirstField', { args: {} }, (element: Element) =>
  Effect.sync(() => {
    const target = element.querySelector('[data-tool-field] :is(input, textarea, button), #tool-run')
    if (target instanceof HTMLElement) target.focus()
  }),
)

const styles = {
  body: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }),
  searchRow: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 1.25,
    paddingBlock: 0,
    paddingInline: 1.75,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    color: 'fg-subtle',
  }),
  input: css.class({
    flex: 1,
    height: '48px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'base',
    outline: 'none',
    _placeholder: { color: 'fg-subtle' },
    phone: { height: '52px' },
  }),
  list: css.class({ minHeight: 0, padding: 0.75, overflowY: 'auto' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    width: '100%',
    minHeight: '36px',
    $raw: { padding: '7px 10px' },
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    '&[data-active="true"]': { backgroundColor: 'bg-active' },
    phone: { minHeight: '44px' },
  }),
  lines: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', flex: 1, minWidth: 0 }),
  label: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  match: css.class({ backgroundColor: 'transparent', color: 'accent-ink', fontWeight: 'semibold' }),
  description: css.class({ maxWidth: '100%', color: 'fg-subtle', fontSize: 'xs' }),
  // DSH's thread marks: a ring while it works, a dot while it waits on someone, × when it failed, ✓ when done.
  state: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '14px',
    height: '14px',
    boxSizing: 'border-box',
    borderRadius: 'full',
    color: 'fg-subtle',
    fontSize: 'sm',
    lineHeight: 1,
    '&[data-state="idle"], &[data-state="none"]': { borderWidth: '1.5px', borderStyle: 'solid', borderColor: 'border-strong' },
    '&[data-state="working"]': { borderWidth: '1.5px', borderStyle: 'solid', borderColor: 'accent', borderTopColor: 'transparent' },
    '&[data-state="waiting"]': {
      borderWidth: '3px',
      borderStyle: 'solid',
      borderColor: 'transparent',
      backgroundColor: 'warning',
      backgroundClip: 'padding-box',
    },
    '&[data-state="failed"]': { color: 'danger-ink' },
    '&[data-state="done"]': { color: 'success-ink' },
  }),
  // A phone has no keyboard to press them with.
  keys: css.class({ display: 'inline-flex', flex: 'none', gap: 0.5, phone: { display: 'none' } }),
  chevron: css.class({ flex: 'none', color: 'fg-subtle' }),
  keysThen: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  key: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '20px',
    height: '20px',
    paddingInline: 0.5,
    boxSizing: 'border-box',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontFamily: 'inherit',
    fontSize: 'xs',
  }),
  tabsRow: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 1, paddingInline: 1.25, paddingBlock: 0.75 }),
  tabs: css.class({ display: 'flex', flex: 1, minWidth: 0, gap: 0.25, overflowX: 'auto', scrollbarWidth: 'none' }),
  tab: css.class({
    flex: 'none',
    minHeight: '28px',
    paddingInline: 1.25,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', color: 'fg', fontWeight: 'medium' },
    phone: { minHeight: '44px' },
  }),
  prefixesButton: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  hideOnPhone: css.class({ phone: { display: 'none' } }),
  ask: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  tabPrefix: css.class({ marginLeft: 0.75, color: 'fg-subtle', fontSize: 'xs' }),
  prefixHint: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    margin: 0,
    paddingInline: 1.25,
    paddingBlock: 0.5,
    overflowX: 'auto',
    scrollbarWidth: 'none',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    whiteSpace: 'nowrap',
  }),
  prefixPick: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px', minWidth: '44px', justifyContent: 'center' },
  }),
  footer: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 2,
    paddingInline: 1.75,
    paddingBlock: 0.75,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    color: 'fg-muted',
    fontSize: 'xs',
    phone: { display: 'none' },
  }),
  hint: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5 }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, minHeight: 0, padding: 1.75, overflowY: 'auto' }),
  formHead: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }),
  title: css.class({ margin: 0, fontSize: 'base', fontWeight: 'semibold' }),
  step: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  formDescription: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  fields: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm' }),
  fieldLabel: css.class({ color: 'fg', fontWeight: 'medium' }),
  fieldDescription: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
  confirm: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'danger-ink', fontSize: 'sm', phone: { minHeight: '44px' } }),
  actions: css.class({ display: 'flex', justifyContent: 'space-between', gap: 1, paddingTop: 0.5 }),
  // The palette footer's key hints, pressable: Escape and Enter, as Raycast's action bar names them.
  action: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    paddingInline: 0.75,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    _disabled: { cursor: 'default', opacity: 0.6 },
    phone: { minHeight: '44px', minWidth: '44px' },
  }),
  primaryAction: css.class({ color: 'fg', fontWeight: 'medium' }),
  output: css.class({ margin: 0, maxHeight: '220px', overflow: 'auto', fontFamily: 'mono', fontSize: 'xs', whiteSpace: 'pre-wrap' }),
  status: css.class({ color: 'fg-muted' }),
  table: css.class({ width: '100%', borderCollapse: 'collapse', fontSize: 'xs', '& th, & td': { paddingInline: 0.75, paddingBlock: 0.5, textAlign: 'left' } }),
}

const PaletteModel = Schema.Struct({
  query: Schema.String,
  /** The row the keys highlight; empty means the first one. */
  active: Schema.String,
  /** The tab: Everything (`''`), the commands alone (`>`) or a scope's id. */
  scope: Schema.String,
  /** The scopes' last read: the tabs on offer and their rows for `scopedQuery`. */
  /** The form opened from a row with every required field filled: its Run button takes the focus, one Enter runs it. */
  prefilled: Schema.Boolean,
  scoped: ScopesRead,
  scopedQuery: Schema.String,
  /** The open nested page's title, while `scope` is one (`page:<action>`). */
  pageTitle: Schema.String,
  loading: Schema.Boolean,
  error: Schema.String,
  /** What `tools.list` offered at this open: one generated row per exposed operation. */
  tools: Schema.Array(PaletteTool),
  /** The shell actions' chunk arrived: the rows read it from its module (`loadedShellActions`), functions and all. */
  actionsReady: Schema.Boolean,
  /** The page commands whose row query this open asked for already. */
  asked: Schema.Array(Schema.String),
  /** Their answers, by action name. */
  queried: Schema.Record(Schema.String, Schema.Json),
  /** The generated action being filled in; `null` lists the rows. */
  form: Schema.NullOr(ToolForm),
  /** The pickers' rows of the open form, by field. */
  picks: Schema.Record(Schema.String, Schema.Array(PickOption)),
  result: Schema.NullOr(ToolResult),
  running: Schema.Boolean,
})
type PaletteModel = typeof PaletteModel.Type

const PaletteDef = Html.component({
  name: 'Palette',
  props: PaletteProps,
  model: PaletteModel,
  message: PaletteMessage,
  events: PaletteEvents,
})

/**
 * What the palette lists for its model and the shell's current context: the same ranking the shell's rows always had
 * (`PaletteRows.rows`). The context is the live prop, never a copy taken at open: a plugin panel that registers while the
 * palette is open (the plugins' UI loads after boot) gets its row without the query changing.
 */
/** The row kind a plugin declares for the row the palette opened on, while that plugin is on. */
const kindOf = (object: RowObject | null) => (object === null ? undefined : pageRegistry.rowKinds().find(kind => kind.kind === object.kind))

/** The focused row's actions, from the exposed operations this open read. */
const objectRowsOf = (model: PaletteModel, object: RowObject | null) => {
  const kind = kindOf(object)
  return kind === undefined || object === null ? [] : PaletteRows.objectRows({ kind, object, tools: model.tools })
}

/** A form opened from a row gets the row's id in the field its operation names that kind by. */
const filledFromRow = (form: ToolForm, tools: ReadonlyArray<PaletteTool>, object: RowObject | null) => {
  const kind = kindOf(object)
  const tool = tools.find(each => each.operation === form.operation)
  const action = kind === undefined || tool === undefined ? undefined : rowActions({ kind, tools: [tool] })[0]
  if (action === undefined || object === null || Object.keys(form.value).length > 0) return { form, prefilled: false }
  return { form: { ...form, value: { [action.field]: object.id } }, prefilled: action.complete }
}

export const paletteRows = (model: PaletteModel, context: PaletteContext, object: RowObject | null = null): ReadonlyArray<BoundPaletteRow> =>
  WebCommands.rows(
    PaletteRows.rows({
      query: model.query,
      context,
      tools: model.tools,
      actions: loadedShellActions() ?? [],
      queried: model.queried,
      // A read for an older query lists nothing: its rows would run for words no longer typed.
      scoped: model.scopedQuery === model.query.trim() ? model.scoped : { scopes: model.scoped.scopes, rows: {} },
      scope: model.scope,
      object: objectRowsOf(model, object),
    }),
  )

/** The row queries a query names now and this open has not read: each command's, once. */
const rowReads = (model: PaletteModel, context: PaletteContext) => {
  const query = { ...context, query: model.query }
  const reads = (loadedShellActions() ?? []).flatMap(action => {
    const read = model.asked.includes(action.name) ? undefined : action.rows?.read(query)
    return read === undefined ? [] : [{ name: action.name, ...read }]
  })
  return { asked: [...model.asked, ...reads.map(read => read.name)], commands: reads.map(read => ReadRows.make(read)) }
}

const activeKey = (model: PaletteModel, rows: ReadonlyArray<BoundPaletteRow>) =>
  rows.some(row => row.key === model.active) ? model.active : (rows[0]?.key ?? '')

/** Every registration on the page's registry: the plugins' page commands arrive with `ui.contributions`. */
const commandChanges = Stream.callback<PaletteMessage>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => pageRegistry.subscribe(() => Queue.offerUnsafe(queue, PaletteMessage.CommandsChanged()))),
    unsubscribe => Effect.sync(unsubscribe),
  ).pipe(Effect.andThen(Effect.never)),
)

/** A field's element id from its path: `tool-field-due-day`, as tests and WebMCP find it. */
const fieldId = (path: ReadonlyArray<string>) => `tool-field-${path.join('-').replace(/[^A-Za-z0-9_-]/gu, '-')}`

export const PaletteNoDeps = PaletteDef.make({
  init: $ => {
    const query = $.props.query
    const kind = kindOf($.props.object)
    const heading = kind === undefined || $.props.object === null ? '' : PaletteRows.objectHeading(kind, $.props.object)
    const onObject = $.props.objectOnly && heading !== ''
    const seeded = $.set({
      query,
      active: '',
      scope: onObject ? objectPage : everything,
      scoped: { scopes: PaletteScopes.known($.props.context.threadId), rows: {}, error: '' },
      scopedQuery: '',
      pageTitle: onObject ? heading : '',
      loading: query.trim() !== '',
      error: $.props.error,
      tools: [],
      actionsReady: loadedShellActions() !== undefined,
      asked: [],
      queried: {},
      form: $.props.tool === '' ? null : ToolCatalog.formFor($.props.tool),
      prefilled: false,
      picks: {},
      result: null,
      running: false,
    })
    const rows = rowReads(seeded.model, $.props.context)
    const opened = seeded.evolve({ asked: rows.asked })
    const reads = [LoadTools.make(), ...(loadedShellActions() === undefined ? [LoadActions.make()] : []), ...rows.commands]
    const search = [ReadScopes.make({ query: query.trim(), threadId: $.props.context.threadId })]
    // A form opened by a command takes its own focus as it mounts; the rows start in the query field, except on a sheet.
    return $.props.tool === '' && !$.props.sheet
      ? opened.run(
          ...reads,
          ...search,
          HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused()),
        )
      : opened.run(...reads, ...search)
  },
  update: {
    // A typed `t:` or `>` opens that tab and leaves the rest in the field, as DSH's prefixes and VS Code's `>` do.
    Typed: ($, { value }) => {
      // `?` lists the prefixes in Everything, from any tab: nothing to search for.
      if (value.trim() === PaletteScopes.help) return $.evolve({ query: value, scope: everything, active: '', loading: false, error: '' })
      const prefixed = PaletteScopes.prefixed(value, $.model.scoped.scopes)
      const query = prefixed?.rest ?? value
      const typed = $.evolve({ query, scope: prefixed?.scope ?? $.model.scope, active: '', loading: query.trim() !== '', error: '' })
      const rows = rowReads(typed.model, $.props.context)
      return typed.evolve({ asked: rows.asked }).run(...rows.commands, ReadScopes.make({ query: query.trim(), threadId: $.props.context.threadId }))
    },
    ScopeChosen: ($, { scope }) => $.evolve({ scope, active: '' }).run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused())),
    PrefixPicked: ($, { prefix }) => $.run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Typed({ value: prefix }))),
    PageOpened: ($, { page, title }) =>
      $.evolve({ scope: page, pageTitle: title, query: '', active: '' }).run(
        ReadScopes.make({ query: '', threadId: $.props.context.threadId }),
        HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused()),
      ),
    // VS Code's theme picker paints the editor as the arrows move: a row that previews what it would run tells the shell
    // which one the highlight is on, and which one it left.
    Moved: ($, { key }) => {
      const rows = paletteRows($.model, $.props.context, $.props.object)
      const before = rows.find(row => row.key === activeKey($.model, rows))
      const after = rows.find(row => row.key === key)
      const moved = $.evolve({ active: key }).run(RevealListRow.make({ id: `palette-row-${key}` }).pipe(Command.asNoop))
      if (after?.previews === true) return moved.emit(PaletteEvents.Previewed({ command: after.command }))
      return before?.previews === true ? moved.emit(PaletteEvents.Unpreviewed({ command: before.command })) : moved
    },
    // A row is the command it names (`ui-control/commands.ts`): the shell runs it through the page's controller, so a
    // row that opens an operation's form is `page.palette.tool` and this body remounts on the seed with the form.
    Ran: ($, { command }) => $.emit(PaletteEvents.Ran({ command })),
    // Escape: a preview the highlight left behind is put back before the palette goes (`ShellAction.preview` with no input).
    Closed: $ => {
      const rows = paletteRows($.model, $.props.context, $.props.object)
      const active = rows.find(row => row.key === activeKey($.model, rows))
      const closed = $.emit(PaletteEvents.Closed())
      return active?.previews === true ? $.emit(PaletteEvents.Unpreviewed({ command: active.command })).emit(PaletteEvents.Closed()) : closed
    },
    // A tab whose plugin went off while the palette was open falls back to Everything.
    ScopesFound: ($, { query, read }) => {
      // A prefix seeded (`page.palette.open` with `t:`) or typed before the first read names its tab once the scopes are known.
      const seeded = $.model.scope === everything ? PaletteScopes.prefixed($.model.query, read.scopes) : null
      if (seeded !== null)
        return $.evolve({ scoped: read, scope: seeded.scope, query: seeded.rest, active: '', loading: seeded.rest.trim() !== '' }).run(
          ReadScopes.make({ query: seeded.rest.trim(), threadId: $.props.context.threadId }),
        )
      return $.evolve({
        scoped: read,
        scopedQuery: query,
        loading: false,
        // A refusal the shell seeded stays until the person types; a scope that could not be read says so.
        error: read.error === '' ? $.model.error : read.error,
        scope:
          $.model.scope === everything ||
          $.model.scope === commandsOnly ||
          $.model.scope.startsWith('page:') ||
          read.scopes.some(scope => scope.id === $.model.scope)
            ? $.model.scope
            : everything,
      })
    },
    ToolsLoaded: ($, { tools }) => {
      const filled = $.model.form === null ? undefined : filledFromRow($.model.form, tools, $.props.object)
      const loaded = filled === undefined ? $.evolve({ tools }) : $.evolve({ tools, form: filled.form, prefilled: filled.prefilled })
      const form = loaded.model.form
      const tool = form === null ? undefined : tools.find(each => each.operation === form.operation)
      const body = loadedPaletteTools()
      if (form === null || tool === undefined || body === undefined) return loaded
      const shape = body.formOf(tool)
      const pickers = shape.fields.flatMap(field => (field.picker === undefined ? [] : [{ field: field.name, ...field.picker }]))
      // Linear's contextual default: a thread picker starts on the thread the palette was opened from.
      const focused = $.props.context.threadId
      const value = pickers.reduce(
        (seeded, picker) =>
          picker.list === 'threads.list' && focused !== '' && seeded[picker.field] === undefined ? { ...seeded, [picker.field]: focused } : seeded,
        form.value,
      )
      // A form a row filled completely opens on its last step (Raycast's ↵ on an action whose arguments are known): Enter runs it.
      const step = loaded.model.prefilled && shape.stepped ? Math.max(shape.fields.length - 1, 0) : form.step
      return loaded.evolve({ form: { ...form, value, step } }).run(...pickers.map(picker => ReadPicks.make(picker)))
    },
    PicksRead: ($, { field, options }) => $.evolve({ picks: { ...$.model.picks, [field]: options } }),
    ActionsLoaded: $ => {
      const ready = $.evolve({ actionsReady: true })
      const rows = rowReads(ready.model, $.props.context)
      return ready.evolve({ asked: rows.asked }).run(...rows.commands)
    },
    // A plugin's commands register once the page's `ui.contributions` answers, maybe after the person typed.
    CommandsChanged: $ => {
      const rows = rowReads($.model, $.props.context)
      return rows.commands.length === 0 ? $ : $.evolve({ asked: rows.asked }).run(...rows.commands)
    },
    RowsRead: ($, { name, answer }) => $.evolve({ queried: { ...$.model.queried, [name]: answer } }),
    // A failure while a form is open is that form's own: it stays beside the fields the person filled in.
    Failed: ($, { message }) =>
      $.model.form === null ? $.evolve({ error: message, loading: false }) : $.evolve({ loading: false, form: { ...$.model.form, error: message } }),
    ToolDrafted: ($, { path, text }) =>
      $.model.form === null ? $ : $.evolve({ form: { ...$.model.form, drafts: { ...$.model.form.drafts, [path.join('/')]: text }, error: '' } }),
    ToolSet: ($, { path, value }) => {
      const form = $.model.form
      const tool = form === null ? undefined : $.model.tools.find(each => each.operation === form.operation)
      const body = loadedPaletteTools()
      if (form === null || tool === undefined || body === undefined) return $
      const key = path.join('/')
      const drafts = Object.fromEntries(Object.entries(form.drafts).filter(([draft]) => draft !== key && draft !== `${key}/$new`))
      const set = { ...form, value: body.setValue(tool, form.value, path, value), drafts, error: '' }
      // Raycast's dropdown argument: a pick on the field a step asks moves on by itself.
      const stepped = body.formOf(tool)
      const asked = stepped.stepped ? stepped.fields[form.step] : undefined
      const advance = asked !== undefined && asked.picker !== undefined && path.length === 1 && path[0] === asked.name && form.step < stepped.fields.length - 1
      return $.evolve({ form: advance ? { ...set, step: form.step + 1 } : set })
    },
    ToolUnset: ($, { path }) => {
      const form = $.model.form
      const body = loadedPaletteTools()
      if (form === null || body === undefined) return $
      const key = path.join('/')
      return $.evolve({
        form: {
          ...form,
          value: body.unsetValue(form.value, path),
          drafts: Object.fromEntries(Object.entries(form.drafts).filter(([draft]) => draft !== key)),
          error: '',
        },
      })
    },
    ToolConfirmed: $ => ($.model.form === null ? $ : $.evolve({ form: { ...$.model.form, confirmed: !$.model.form.confirmed, error: '' } })),
    ToolSubmitted: $ => {
      const form = $.model.form
      const tool = form === null ? undefined : $.model.tools.find(each => each.operation === form.operation)
      const body = loadedPaletteTools()
      if (form === null || tool === undefined || body === undefined || $.model.running) return $
      // VS Code's quick input: Enter on a step that is not the last checks that field and asks the next one.
      const shape = body.formOf(tool)
      const asked = shape.stepped && form.step < shape.fields.length - 1 ? shape.fields[form.step] : undefined
      if (asked !== undefined) {
        const error = body.fieldError(tool, form, asked.name)
        return $.evolve({ form: error === undefined ? { ...form, step: form.step + 1, error: '' } : { ...form, error } })
      }
      const built = body.inputOf(tool, form)
      if ('error' in built) return $.evolve({ form: { ...form, error: built.error } })
      // The previous refusal is about the values just changed: the run clears it before asking again.
      return $.evolve({ running: true, error: '', form: { ...form, error: '' } }).run(RunTool.make({ operation: tool.operation, input: built.input }))
    },
    ToolEscaped: $ => {
      const form = $.model.form
      if (form === null) return $
      // A form a row filled opened on its last step: Escape goes back to the row's actions, one level, as Raycast's does.
      if (form.step > 0 && !$.model.prefilled) return $.evolve({ form: { ...form, step: form.step - 1, error: '' } })
      return $.evolve({ form: null, prefilled: false, picks: {}, result: null, error: '' }).run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused()))
    },
    ToolBack: $ =>
      $.evolve({ form: null, prefilled: false, picks: {}, result: null, error: '' }).run(HtmlCommand.focus(PaletteInput, () => PaletteMessage.Focused())),
    // The form stays open with its result: the same action can run again with other values.
    ToolAnswered: ($, { result }) => $.evolve({ running: false, result }).run(HtmlCommand.focus(ToolRun, () => PaletteMessage.Focused())),
    ToolFailed: ($, { message }) =>
      ($.model.form === null ? $.evolve({ running: false, error: message }) : $.evolve({ running: false, form: { ...$.model.form, error: message } })).run(
        HtmlCommand.focus(ToolRun, () => PaletteMessage.Focused()),
      ),
    Focused: $ => $,
  },
  subscriptions: () => [Subscription.make('commands', commandChanges)],
  view: (h, model) => {
    const rows = paletteRows(model, h.props.context, h.props.object)
    const active = activeKey(model, rows)
    const move = (delta: number) => {
      const key = PaletteRows.nextKey(rows, active, delta)
      return key === '' ? undefined : PaletteMessage.Moved({ key })
    }
    // DSH's Ask DSH: the query becomes a new thread's first message, in its box for the person to send.
    const ask = PaletteMessage.Ran({ command: { id: 'page.thread.new', input: { draft: model.query.trim() } } })
    /** A row runs its command, or opens its nested page (Linear's `Change theme…`). */
    const chose = (row: BoundPaletteRow) => {
      if (row.fills !== undefined) return PaletteMessage.PrefixPicked({ prefix: row.fills })
      return row.opens === undefined ? PaletteMessage.Ran({ command: row.command }) : PaletteMessage.PageOpened({ page: row.opens, title: row.label })
    }
    const ranOf = (key: string) => {
      const row = rows.find(candidate => candidate.key === key)
      return row === undefined ? undefined : chose(row)
    }
    /** Mod+Enter: the row's secondary action, wherever the highlight is (Raycast's ⌘↵). */
    const secondary = () => {
      const row = rows.find(candidate => candidate.keys?.[0] === 'Mod')
      return row === undefined ? undefined : chose(row)
    }
    const onObject = model.scope === objectPage

    const apple = isApple()
    const typed = model.query.trim()

    /** The label with the characters the query matched marked, as Linear's menu highlights them. */
    const labelView = (label: string) => {
      const hits = new Set(typed === '' ? [] : fuzzyMatches(typed, label))
      if (hits.size === 0) return h.span.class(styles.label).children(label)
      return h.span
        .class(styles.label)
        .children(...[...label].map((character, index) => (hits.has(index) ? h.mark.class(styles.match).children(character) : character)))
    }

    /** A scope row's state, as DSH's thread rows draw it: a ring while working, a dot while waiting, × failed, ✓ done. */
    const stateView = (state: string) =>
      h.span
        .class(styles.state)
        .attr('data-state', state === '' ? 'none' : state)
        .attr('aria-hidden', 'true')
        .children(state === 'failed' ? '×' : state === 'done' ? '✓' : '')

    /**
     * The page-wide key that runs the row's command, at the row's far end: two caps and a word for a sequence ("G then
     * N"), and the binding (`data-row-keys`) for a reader that wants the label alone.
     */
    const keysView = (shortcut: Shortcut | undefined) =>
      shortcut === undefined
        ? []
        : [
            h.span
              .class(styles.keys)
              .attr('data-row-keys', bindingOf(shortcut))
              .attr('aria-label', `Shortcut ${shortcut.keys.join(shortcut.sequence === true ? ' then ' : ' ')}`)
              .children(
                ...shortcut.keys.flatMap((key, index) => [
                  ...(index > 0 && shortcut.sequence === true ? [h.span.class(styles.keysThen).children('then')] : []),
                  h.kbd.class(styles.key).children(keyLabel(key, apple)),
                ]),
              ),
          ]

    const rowView = (row: BoundPaletteRow) => {
      // A row's own keys (a focused row's primary and secondary action) before the page-wide key of its command.
      const shortcut = row.keys === undefined || row.keys.length === 0 ? shortcutFor(row.command.id) : { keys: row.keys, action: row.label, commands: [] }
      return h.button
        .key(row.key)
        .attr('type', 'button')
        .class(styles.row)
        .attr('role', 'option')
        .attr('id', `palette-row-${row.key}`)
        .attr('data-value', row.key)
        .attr('data-active', row.key === active ? 'true' : 'false')
        .attr('aria-selected', row.key === active ? 'true' : 'false')
        .attr('aria-keyshortcuts', shortcut === undefined ? undefined : WebKeys.ariaKeys(bindingOf(shortcut), apple))
        .on('click', chose(row))
        .children(
          ...(row.state === undefined ? [] : [stateView(row.state)]),
          h.span
            .class(styles.lines)
            .children(labelView(row.label), ...(row.description === '' ? [] : [h.span.class(classes(styles.description, truncate)).children(row.description)])),
          ...(row.fills === undefined ? keysView(shortcut) : [h.kbd.class(styles.key).children(row.fills)]),
          ...(row.opens === undefined ? [] : [h.span.class(styles.chevron).attr('aria-hidden', 'true').children('›')]),
        )
    }

    /** Consecutive rows of one group under one heading, in the rows' own (keyboard) order. */
    const sections = rows.reduce<Array<{ readonly heading: string; readonly rows: Array<BoundPaletteRow> }>>((found, row) => {
      const last = found.at(-1)
      if (last !== undefined && last.heading === row.group) last.rows.push(row)
      else found.push({ heading: row.group, rows: [row] })
      return found
    }, [])

    const scopes = model.scoped.scopes
    const chosenScope = scopes.find(scope => scope.id === model.scope)
    const emptyText = () => {
      if (model.loading) return 'Searching…'
      if (chosenScope !== undefined && typed === '') return `Type to search ${chosenScope.title.toLowerCase()}.`
      return chosenScope === undefined ? 'No commands or threads match.' : `No ${chosenScope.title.toLowerCase()} match.`
    }

    const listView = () =>
      h.div
        .attr('id', 'palette-list')
        .class(styles.list)
        .attr('role', 'listbox')
        .attr('aria-label', chosenScope?.title ?? 'Commands')
        .children(
          ...sections.flatMap(section => [
            h.p.class(overlayStyles.heading).children(section.heading),
            h.div.class(overlayStyles.group).children(...section.rows.map(rowView)),
          ]),
          ...(rows.length === 0 ? [h.p.attr('id', 'palette-empty').class(overlayStyles.empty).children(emptyText())] : []),
        )

    const tabId = (id: string) => {
      if (id === everything) return 'everything'
      if (id === commandsOnly) return 'commands'
      return id.startsWith('page:') ? 'page' : id.replace(/[^A-Za-z0-9_-]/gu, '-')
    }

    /** DSH's tabs over the rows: Everything, then each scope a plugin contributes, in its rank order, with its prefix. */
    const tab = (id: string, title: string, prefix?: string) =>
      h.button
        .key(`tab:${id}`)
        .attr('type', 'button')
        .attr('role', 'tab')
        .attr('id', `palette-tab-${tabId(id)}`)
        .attr('aria-selected', model.scope === id ? 'true' : 'false')
        .attr('aria-controls', 'palette-list')
        .class(styles.tab)
        .on('click', PaletteMessage.ScopeChosen({ scope: id }))
        .children(title, ...(prefix === undefined ? [] : [h.span.class(styles.tabPrefix).attr('aria-hidden', 'true').children(prefix)]))

    const tabsView = () =>
      h.div.class(styles.tabsRow).children(
        h.div
          .attr('role', 'tablist')
          .attr('aria-label', 'Search in')
          .class(styles.tabs)
          .children(
            tab(everything, 'Everything'),
            ...scopes.map(scope => tab(scope.id, scope.title, scope.prefix === undefined ? undefined : `${scope.prefix}:`)),
            ...(model.scope === commandsOnly ? [tab(commandsOnly, 'Commands', commandsOnly)] : []),
            ...(model.scope.startsWith('page:') ? [tab(model.scope, model.pageTitle)] : []),
          ),
        h.button
          .attr('type', 'button')
          .attr('id', 'palette-prefixes')
          .class(styles.prefixesButton)
          .attr('aria-expanded', typed === PaletteScopes.help ? 'true' : 'false')
          .attr('aria-controls', 'palette-list')
          .on('click', PaletteMessage.PrefixPicked({ prefix: PaletteScopes.help }))
          .children(h.kbd.class(styles.key).children('?'), h.span.class(styles.hideOnPhone).children('Prefixes')),
      )

    /** The empty palette's one line of prefixes (VS Code's Quick Open hint, DSH's prefix line): a press types one. */
    const prefixHintView = () =>
      h.div
        .attr('id', 'palette-prefix-hint')
        .class(styles.prefixHint)
        .children(
          ...PaletteScopes.prefixes(scopes).map(entry =>
            h.button
              .key(`hint:${entry.prefix}`)
              .attr('type', 'button')
              .attr('aria-label', `${entry.title}: type ${entry.prefix}`)
              .class(styles.prefixPick)
              .on('click', PaletteMessage.PrefixPicked({ prefix: entry.prefix }))
              .children(h.kbd.class(styles.key).children(entry.prefix), h.span.class(styles.hideOnPhone).children(entry.title)),
          ),
        )

    /** The keys this list answers, as DSH's footer names them. */
    const footerView = () =>
      h.div
        .attr('id', 'palette-footer')
        .class(styles.footer)
        .attr('aria-hidden', 'true')
        .children(
          h.span.class(styles.hint).children(h.kbd.class(styles.key).children('↑'), h.kbd.class(styles.key).children('↓'), 'Navigate'),
          h.span.class(styles.hint).children(h.kbd.class(styles.key).children('Enter'), onObject ? 'Run' : 'Open'),
          ...(onObject
            ? [h.span.class(styles.hint).children(h.kbd.class(styles.key).children(keyLabel('Mod', apple)), h.kbd.class(styles.key).children('↵'), 'Secondary')]
            : []),
          ...(model.scope === everything || onObject ? [] : [h.span.class(styles.hint).children(h.kbd.class(styles.key).children('⌫'), 'Everything')]),
          h.span.class(styles.hint).children(h.kbd.class(styles.key).children('Esc'), onObject ? 'Back' : 'Close'),
        )

    type FormFields = ReturnType<NonNullable<ReturnType<typeof loadedPaletteTools>>['formOf']>['fields']
    /** One field the Settings way (`setting-controls.ts`): its control from its schema's shape, or a picker of its list's rows. */
    const controlOf = (form: ToolForm, field: FormFields[number]) => {
      const path = [field.name]
      const picks = model.picks[field.name]
      if (field.picker !== undefined && picks !== undefined && picks.length > 0) {
        const value = form.value[field.name]
        const chosen = typeof value === 'string' ? value : ''
        return SelectField(h, {
          key: fieldId(path),
          props: {
            id: fieldId(path),
            label: field.label,
            value: chosen,
            placeholder: field.placeholder === '' ? `Pick a ${field.label.toLowerCase()}` : field.placeholder,
            wide: true,
            options: [...(field.required ? [] : [{ value: '', label: field.placeholder === '' ? 'None' : field.placeholder }]), ...picks],
          },
          onEmit: { Changed: ({ value: next }) => (next === '' ? PaletteMessage.ToolUnset({ path }) : PaletteMessage.ToolSet({ path, value: next })) },
        })
      }
      return shapeControl({
        h,
        shape: field.shape,
        root: form.value,
        path,
        key: `tool-${field.name}`,
        label: field.label,
        invalid: false,
        optional: !field.required,
        idOf: fieldId,
        draftOf: at => form.drafts[at.join('/')],
        placeholderOf: at => (at.length === 1 && at[0] === field.name ? field.placeholder : undefined),
        events: {
          edited: (at, text) => PaletteMessage.ToolDrafted({ path: at, text }),
          committed: (at, text) => PaletteMessage.ToolDrafted({ path: at, text }),
          set: (at, value) => PaletteMessage.ToolSet({ path: at, value }),
          unset: at => PaletteMessage.ToolUnset({ path: at }),
        },
      })
    }

    const resultView = (result: ToolResult) =>
      h.div
        .attr('id', 'tool-result')
        .attr('role', 'status')
        .children(
          ...(result.columns.length === 0
            ? []
            : [
                h.table
                  .class(styles.table)
                  .children(
                    h.thead.children(h.tr.children(...result.columns.map(column => h.th.children(column)))),
                    h.tbody.children(...result.rows.map(row => h.tr.children(...row.map(cell => h.td.children(cell))))),
                  ),
              ]),
          ...(result.lines.length === 0
            ? []
            : [
                h.pre
                  .class(styles.output)
                  .children(...result.lines.map(line => (line.status ? h.span.class(styles.status) : h.span).children(`${line.text}\n`))),
              ]),
        )

    /** What an operation does, in its first sentence: the rest is for the agents that read the whole of it. */
    const summaryOf = (tool: PaletteTool) => tool.description.split(/(?<=\.)\s+|\bRuns only when\b/iu)[0]?.trim() ?? ''

    /**
     * Raycast's argument form and VS Code's quick input: three fields or fewer are asked one at a time (Enter moves on,
     * Escape comes back), more are one form the Settings way; Enter runs, the answer shows under it, a refusal with its
     * hint next to the field that caused it.
     */
    const formView = (form: ToolForm, tool: PaletteTool) => {
      const body = loadedPaletteTools()
      const shape = body === undefined ? { fields: [], stepped: false } : body.formOf(tool)
      const step = Math.min(form.step, Math.max(shape.fields.length - 1, 0))
      const asked = shape.stepped ? shape.fields.slice(step, step + 1) : shape.fields
      const last = !shape.stepped || step >= shape.fields.length - 1
      const fieldView = (field: FormFields[number]) =>
        h.div
          .key(`field-${field.name}`)
          .class(styles.field)
          .attr('data-tool-field', field.name)
          .children(
            h.label
              .class(styles.fieldLabel)
              .attr('for', fieldId([field.name]))
              .attr('data-tip', field.name)
              .children(field.label),
            ...(field.description === '' ? [] : [h.p.class(styles.fieldDescription).children(...descriptionNodes(h, field.description))]),
            controlOf(form, field),
          )
      const summary = summaryOf(tool)
      return h.form
        .attr('id', 'tool-form')
        .class(styles.form)
        .attr('data-operation', tool.operation)
        .attr('novalidate', '')
        .on('submit', PaletteMessage.ToolSubmitted())
        .on('keydown', ({ key }) => (key === 'Escape' ? PaletteMessage.ToolEscaped() : undefined), { preventDefault: true })
        .children(
          h.div.class(styles.formHead).children(
            h.p.class(styles.title).attr('data-tip', tool.operation).children(ToolCatalog.title(tool)),
            ...(shape.stepped && shape.fields.length > 1
              ? [
                  h.span
                    .attr('id', 'tool-step')
                    .class(styles.step)
                    .children(`${step + 1}/${shape.fields.length}`),
                ]
              : []),
          ),
          ...(summary === '' || summary === tool.operation ? [] : [h.p.class(styles.formDescription).children(...descriptionNodes(h, summary))]),
          // Each step mounts its own fields, so the focus lands in the field the step asks.
          h.div
            .key(`step-${shape.stepped ? step : 'all'}`)
            .class(styles.fields)
            .onMount((model.prefilled ? FocusRun({}) : FocusFirstField({})).pipe(Mount.map(() => Component.noop)))
            .children(...asked.map(fieldView)),
          ...(last && body !== undefined && body.isDestructive(tool)
            ? [
                h.label
                  .class(styles.confirm)
                  .children(
                    h.input.attr('type', 'checkbox').attr('id', 'tool-confirm').checked(form.confirmed).on('click', PaletteMessage.ToolConfirmed()),
                    h.span.children('Confirm'),
                  ),
              ]
            : []),
          ...(form.error === '' ? [] : [h.p.class(inlineError).attr('role', 'alert').children(form.error)]),
          // Raycast's action bar: what Escape and Enter do, as buttons a pointer or a finger can press too.
          h.div.class(styles.actions).children(
            h.button
              .attr('id', 'tool-back')
              .class(styles.action)
              .attr('type', 'button')
              .on('click', step > 0 && shape.stepped && !model.prefilled ? PaletteMessage.ToolEscaped() : PaletteMessage.ToolBack())
              .children(h.kbd.class(classes(styles.key, styles.hideOnPhone)).children('Esc'), 'Back'),
            h.button
              .ref(ToolRun)
              .attr('id', 'tool-run')
              .class(classes(styles.action, styles.primaryAction))
              .attr('type', 'submit')
              .disabled(model.running)
              .children(model.running ? 'Running…' : last ? 'Run' : 'Next', h.kbd.class(classes(styles.key, styles.hideOnPhone)).children('↵')),
          ),
          ...(model.result === null || model.result.operation !== tool.operation ? [] : [resultView(model.result)]),
        )
    }

    const chosen = model.form === null ? undefined : model.tools.find(tool => tool.operation === model.form?.operation)
    return (
      h.div
        .attr('id', 'palette-body')
        .class(styles.body)
        // Escape anywhere but a form (which steps back itself): a row's actions go back to Everything, Everything closes.
        .on(
          'keydown',
          ({ key }) => {
            if (key !== 'Escape' || model.form !== null) return undefined
            return onObject ? PaletteMessage.ScopeChosen({ scope: everything }) : PaletteMessage.Closed()
          },
          { preventDefault: true },
        )
        .children(
          h.div.class(styles.searchRow).children(
            h.span.class(iconMasks.search).attr('aria-hidden', 'true'),
            h.input
              .ref(PaletteInput)
              .attr('id', 'palette-input')
              .class(styles.input)
              .attr('type', 'text')
              .attr('aria-label', chosenScope === undefined ? 'Search commands and threads' : `Search ${chosenScope.title.toLowerCase()}`)
              .attr('role', 'combobox')
              .attr('aria-expanded', 'true')
              .attr('aria-controls', 'palette-list')
              .attr('aria-activedescendant', active === '' ? '' : `palette-row-${active}`)
              .attr('placeholder', chosenScope === undefined ? 'Search threads, messages and commands…' : `Search ${chosenScope.title.toLowerCase()}…`)
              .value(model.query)
              .on('input', ({ value }) => PaletteMessage.Typed({ value }))
              .on(
                'keydown',
                ({ key, meta, ctrl }) => {
                  if (key === 'ArrowDown') return move(1)
                  if (key === 'ArrowUp') return move(-1)
                  if (key === 'Enter' && (meta || ctrl)) return secondary()
                  if (key === 'Enter') return ranOf(active)
                  // A row's actions are one level under Everything: Escape goes back to it before it closes.
                  if (key === 'Escape') return onObject ? PaletteMessage.ScopeChosen({ scope: everything }) : PaletteMessage.Closed()
                  // An empty field leaves Tab to the page: the focus moves on, to Ask the agent first.
                  if (key === 'Tab' && typed !== '') return ask
                  // Backspace in an empty field leaves the tab for Everything, as Raycast and Linear leave a nested page.
                  if (key === 'Backspace' && model.query === '' && model.scope !== everything) return PaletteMessage.ScopeChosen({ scope: everything })
                  return undefined
                },
                { preventDefault: true },
              ),
            h.button
              .attr('type', 'button')
              .attr('id', 'palette-ask')
              .class(styles.ask)
              .on('click', ask)
              .children(h.span.children('Ask the agent'), h.kbd.class(classes(styles.key, styles.hideOnPhone)).children('Tab')),
          ),
          ...(model.form !== null && chosen !== undefined
            ? [formView(model.form, chosen)]
            : [tabsView(), listView(), ...(model.query === '' && model.scope === everything ? [prefixHintView()] : [])]),
          model.error === ''
            ? h.p.attr('id', 'palette-error').children('')
            : h.p.attr('id', 'palette-error').class(inlineError).attr('role', 'alert').children(model.error),
          // A form names its own keys in its action bar.
          ...(model.form !== null && chosen !== undefined ? [] : [footerView()]),
        )
    )
  },
})

/** The palette on Effect UI: its Commands read through the page's connection, provided by the island at mount. */
export const PaletteBody = PaletteNoDeps.pipe(
  Component.provide([LoadActions.layer, LoadTools.layer, ReadScopes.layer, RunTool.layer, ReadRows.layer, ReadPicks.layer]),
)
