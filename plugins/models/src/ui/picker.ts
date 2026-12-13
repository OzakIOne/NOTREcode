import { Command, Component, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { uiContributions } from '@notrecode/runtime-contracts/ui'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, truncate } from '@notrecode/web-plugin/design'
import { closeGlyph } from '@notrecode/web-plugin/dialog-chrome'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { RevealActiveListRow } from '@notrecode/web-plugin/keyboard-list'
import { providerIcon } from '@notrecode/web-plugin/provider-icon'
import { css } from '@notrecode/design/css'
import { Clock, Effect, Option, Schema } from 'effect'
import { ModelInfo, modelsList, ReasoningEffort } from '../contracts.ts'
import { FallbackChains, modelsFallbacksGet, modelsFallbacksSet, modelsRouteGet, modelsRouteSet, PickedRoute } from '../picker-contracts.ts'
import { AccountView, emptyCatalog, Picker, type PickerAccount, PickerAgent, PickerCatalog, type PickerRow } from './picker-rows.ts'

/**
 * The thread the picker acts on, as the composer popover slot hands it over (`IslandParams`): its id, the composer card
 * it hangs from, and the agent, model, effort and account the thread runs with now (`''` when unknown).
 */
const PickerFacts = Schema.Struct({
  threadId: Schema.String,
  anchor: Schema.String,
  agent: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  account: Schema.String,
})
type PickerFacts = typeof PickerFacts.Type

const noFacts: PickerFacts = { threadId: '', anchor: '', agent: '', model: '', effort: '', account: '' }

/** A Settings section that fixes something, as `page.settings.section` opens it and its button names it. */
const SettingsFixTarget = Schema.Struct({ section: Schema.String, title: Schema.String })
type SettingsFixTarget = typeof SettingsFixTarget.Type

/** What a pick asks the page to show: the thread's agent, model, payer and effort (`picker.applied`). */
const Applied = Schema.Struct({
  agent: Schema.String,
  model: Schema.String,
  account: Schema.String,
  accountName: Schema.String,
  effort: Schema.String,
  close: Schema.Boolean,
})
type Applied = typeof Applied.Type

export const PickerMessage = UiSchema.TaggedEnum({
  GotFacts: { facts: PickerFacts },
  LoadedCatalog: { catalog: PickerCatalog, read: Schema.Boolean },
  CatalogFailed: { message: Schema.String, read: Schema.Boolean },
  Typed: { value: Schema.String },
  PressedKey: { key: Schema.String },
  Picked: { key: Schema.String },
  Hovered: { key: Schema.String },
  PickedEffort: { effort: Schema.String },
  /** An account chip: run the shown model on that account (a spent one asks once more first). */
  PickedAccount: { key: Schema.String, account: Schema.String },
  /** A pick: `effort` null keeps the thread's and closes the picker; `account` null takes the row's best account. */
  Ran: { key: Schema.String, effort: Schema.NullOr(Schema.String), account: Schema.NullOr(Schema.String) },
  Dismissed: {},
  Focused: {},
  LoadedDetails: { chains: FallbackChains, startRoute: Schema.NullOr(PickedRoute) },
  /** The thread's route was written (or refused, `error`): a kept pick reaches the page. */
  SavedThreadRoute: { applied: Applied, error: Schema.String },
  /** Use for new threads: the shown model, account and effort become what threads with no pick start on. */
  PressedUseForNew: {},
  SavedStartRoute: { startRoute: Schema.NullOr(PickedRoute), error: Schema.String },
  /** Add fallback: the next row picked joins this model's chain instead of becoming the thread's model. */
  ToggledAddFallback: { on: Schema.Boolean },
  RemovedFallback: { model: Schema.String },
  SavedChains: { chains: FallbackChains, error: Schema.String },
  /** The empty list's button: open the Settings section a plugin declares fixes a picker with nothing to run. */
  PressedFix: { section: Schema.String },
  GotFix: { fix: Schema.NullOr(SettingsFixTarget) },
})

const PickerModel = Schema.Struct({
  facts: PickerFacts,
  catalog: PickerCatalog,
  /** The CLIs whose model list a person asked to read (`List models…`): the catalog read starts them once. */
  readModels: Schema.Boolean,
  loading: Schema.Boolean,
  catalogError: Schema.String,
  /** The row the keys highlight; empty means the picked one, else the first available one. */
  active: Schema.String,
  reveal: Schema.String,
  query: Schema.String,
  chains: FallbackChains,
  /** The model whose fallback the next pick adds, `''` when a pick chooses the thread's model. */
  addingFallbackTo: Schema.String,
  /** The installation's route: what threads with no pick of their own start on. */
  startRoute: Schema.NullOr(PickedRoute),
  /** True while Use for new threads writes, so a second press does not race the first. */
  savingStart: Schema.Boolean,
  /** True while a pick writes the thread's route, so a second pick does not race the first. */
  savingRoute: Schema.Boolean,
  error: Schema.String,
  /** The Settings section a plugin declares fixes a picker with nothing to run, while one does. */
  fix: Schema.NullOr(SettingsFixTarget),
  /** The spent account whose chip asks "Use anyway?"; `''` while none does. */
  confirmSpent: Schema.String,
})
type PickerModel = typeof PickerModel.Type

const decodeAgents = Schema.decodeUnknownEffect(Schema.Array(PickerAgent))
const decodeAccounts = Schema.decodeUnknownEffect(Schema.Array(AccountView))
const decodeModels = Schema.decodeUnknownEffect(Schema.Array(ModelInfo))
const decodeEffort = Schema.decodeUnknownOption(ReasoningEffort)
const decodeRoute = Schema.decodeUnknownOption(PickedRoute)

/** The paired server a `server:<name>/<id>` thread lives on (web-app's fleet threads); `''` for a thread of this server. */
const hostOf = (threadId: string): string => {
  if (!threadId.startsWith('server:')) return ''
  const slash = threadId.indexOf('/')
  return slash === -1 ? '' : threadId.slice('server:'.length, slash)
}

/** The thread the slot names and what it runs with now; Settings or a test mounting it bare gets no thread. */
export class ReadFacts extends Command.Service<ReadFacts>()('models-picker/ReadFacts', { args: {}, success: PickerMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* Effect.serviceOption(IslandParams)

      return () =>
        Effect.succeed(
          PickerMessage.GotFacts({
            facts: Option.match(params, {
              onNone: () => noFacts,
              onSome: value => ({
                threadId: value.threadId ?? '',
                anchor: value.anchor ?? '',
                agent: value.agent ?? '',
                model: value.model ?? '',
                effort: value.effort ?? '',
                account: value.account ?? '',
              }),
            }),
          }),
        )
    }),
  )
}

/**
 * The catalog: the agents with the model ids their CLIs last reported (`includeModels`), else the ids AI accounts keeps
 * for them; opening never starts a CLI (owner round 37): a CLI nobody read shows `List models…`, whose pick reads it
 * (`readModels`) once. `read` asks the API providers for their own lists (one bounded request each). A paired server's
 * thread lists that machine's agents, models and accounts, read through the server's link (`web.serverInvoke`).
 */
export class LoadCatalog extends Command.Service<LoadCatalog>()('models-picker/LoadCatalog', {
  args: { host: Schema.String, read: Schema.Boolean, readModels: Schema.Boolean },
  success: PickerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ host, read, readModels }) => {
        const there = (operation: string, input: Schema.Json) =>
          host === '' ? client.invokeById(operation, input) : client.invokeById('web.serverInvoke', { server: host, operation, input })
        const agentsInput = readModels ? { includeModels: true, readModels: true } : { includeModels: true }
        return Effect.all(
          [
            Effect.flatMap(there('agents.list', agentsInput), decodeAgents),
            host === '' ? client.invoke(modelsList, read ? { read } : {}) : Effect.flatMap(there('models.list', {}), decodeModels),
            Effect.flatMap(there('accounts.list', {}), decodeAccounts).pipe(Effect.orElseSucceed((): ReadonlyArray<AccountView> => [])),
            Clock.currentTimeMillis,
          ],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.map(([agents, models, accounts, now]) =>
            PickerMessage.LoadedCatalog({ catalog: { agents, models, accounts: accounts.map(view => Picker.account(view, now)) }, read }),
          ),
          Effect.catch(error => Effect.succeed(PickerMessage.CatalogFailed({ message: describeError(error), read }))),
        )
      }
    }),
  )
}

/** The fallback chains and what new threads start on, read as it opens. */
export class LoadDetails extends Command.Service<LoadDetails>()('models-picker/LoadDetails', { args: {}, success: PickerMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        Effect.all(
          [
            client.invoke(modelsFallbacksGet, {}).pipe(Effect.orElseSucceed((): FallbackChains => [])),
            client.invoke(modelsRouteGet, { target: { _tag: 'Installation' } }).pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 2 },
        ).pipe(Effect.map(([chains, startRoute]) => PickerMessage.LoadedDetails({ chains, startRoute })))
    }),
  )
}

/** The thread's own route, written before the page shows it: what the chip says is what the next turn runs on. */
export class SaveThreadRoute extends Command.Service<SaveThreadRoute>()('models-picker/SaveThreadRoute', {
  args: { thread: Schema.String, route: PickedRoute, applied: Applied },
  success: PickerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ thread, route, applied }) =>
        client.invoke(modelsRouteSet, { target: { _tag: 'Thread', thread }, route }).pipe(
          Effect.as(PickerMessage.SavedThreadRoute({ applied, error: '' })),
          Effect.catch(error =>
            Effect.succeed(
              PickerMessage.SavedThreadRoute({
                applied,
                error: `Model selection could not be saved: ${describeError(error)}. Pick it again to keep it for this thread.`,
              }),
            ),
          ),
        )
    }),
  )
}

/**
 * Use for new threads: writes what threads with no pick start on (never `agent-loop.defaultAgent`, plans/09) and shows
 * what the installation now holds; a refused write names the command that does the same.
 */
export class SaveStartRoute extends Command.Service<SaveStartRoute>()('models-picker/SaveStartRoute', {
  args: { route: PickedRoute },
  success: PickerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const target = { _tag: 'Installation' } as const

      return ({ route }) =>
        client.invoke(modelsRouteSet, { target, route }).pipe(
          Effect.map(startRoute => PickerMessage.SavedStartRoute({ startRoute, error: '' })),
          Effect.catch(() =>
            client.invoke(modelsRouteGet, { target }).pipe(
              Effect.orElseSucceed(() => null),
              Effect.map(startRoute =>
                PickerMessage.SavedStartRoute({
                  startRoute,
                  error: 'New threads could not be set: run `notre config set agent-loop.modelRoute --scope installation` on the host instead.',
                }),
              ),
            ),
          ),
        )
    }),
  )
}

/** Writes the fallback chains as the picker now has them, and shows what was kept. */
export class SaveChains extends Command.Service<SaveChains>()('models-picker/SaveChains', { args: { chains: FallbackChains }, success: PickerMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ chains }) =>
        client.invoke(modelsFallbacksSet, { chains }).pipe(
          Effect.map(kept => PickerMessage.SavedChains({ chains: kept, error: '' })),
          Effect.catch(() =>
            Effect.succeed(PickerMessage.SavedChains({ chains, error: 'The fallbacks could not be saved: run `notre config set models.fallbacks` instead.' })),
          ),
        )
    }),
  )
}

/** The tag an empty picker carries, as the turn that finds no model fails with it. */
const nothingToRun = 'AgentModelMissing'

/** The Settings section a plugin declares fixes an empty picker (`SettingsSection.fixes`); none when no plugin does. */
export class LoadFix extends Command.Service<LoadFix>()('models-picker/LoadFix', { args: {}, success: PickerMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(uiContributions, {}).pipe(
          Effect.map(entries => {
            const found = entries.flatMap(entry => (entry._tag === 'SettingsSection' && entry.fixes?.includes(nothingToRun) === true ? [entry] : []))[0]
            return PickerMessage.GotFix({ fix: found === undefined ? null : { section: `plugin:${found.id}`, title: found.title } })
          }),
          Effect.orElseSucceed(() => PickerMessage.GotFix({ fix: null })),
        )
    }),
  )
}

/** `model`'s chain with `fallback` added (once), or removed when `remove`: an emptied chain leaves the setting. */
const withFallback = (input: {
  readonly chains: FallbackChains
  readonly model: string
  readonly fallback: string
  readonly remove: boolean
}): FallbackChains => {
  const own = input.chains.find(chain => chain[0] === input.model) ?? [input.model]
  const rest = own.slice(1).filter(model => model !== input.fallback)
  const next = input.remove ? rest : [...rest, input.fallback]
  const others = input.chains.filter(chain => chain[0] !== input.model)
  return next.length === 0 ? others : [...others, [input.model, ...next]]
}

const styles = {
  // A phone dims the page behind the sheet, and a tap on the dimmed page closes it (the popover's outside press). A desktop
  // draws no layer to press: a press on the model chip reaches the chip and closes the picker (owner round 17, r17-img5),
  // and one anywhere else is the kit's outside press.
  layer: css.class({ position: 'fixed', inset: 0, pointerEvents: 'none', phone: { backgroundColor: 'backdrop', pointerEvents: 'auto' } }),
  positioner: css.class({ outline: 'none' }),
  // DSH's two panes side by side: the list on the left, the model under the pointer on the right. In the top layer above
  // the composer card, as tall as the room above the card allows (`--available-height`, the popover's positioning), so a
  // short pane never clips it and it never covers the composer (owner round 12, r12-img14).
  panel: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)',
    width: 'min(664px, calc(100vw - 32px))',
    height: 'min(520px, var(--available-height, 520px))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    // A phone's picker is a bottom sheet (DSH): the whole width, the list over the details, over the home bar.
    phone: {
      position: 'fixed',
      right: 0,
      left: 0,
      bottom: 0,
      width: 'auto',
      height: 'min(85dvh, 37rem)',
      gridTemplateColumns: 'minmax(0, 1fr)',
      gridTemplateRows: 'minmax(0, 1fr)',
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      borderTopLeftRadius: 'xl',
      borderTopRightRadius: 'xl',
      $raw: { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' },
    },
  }),
  left: css.class({
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    padding: 0.75,
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
    borderRightColor: 'border',
    phone: { borderRightWidth: 0 },
  }),
  right: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minHeight: 0,
    overflowY: 'auto',
    paddingInline: 2,
    paddingBlock: 1.75,
    phone: { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border', paddingBlock: 1.25, gap: 1.25 },
  }),
  searchRow: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingBottom: 0.75,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  searchBox: css.class({ position: 'relative', flex: 1, minWidth: 0 }),
  searchIcon: css.class({ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'fg-muted', pointerEvents: 'none' }),
  search: css.class({
    boxSizing: 'border-box',
    width: '100%',
    height: '36px',
    paddingBlock: 0,
    paddingRight: 1.25,
    paddingLeft: 4,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    outline: 'none',
    _focus: { borderColor: 'accent' },
    phone: { height: '44px', fontSize: 'field' },
  }),
  close: css.class({
    display: 'none',
    minWidth: '44px',
    minHeight: '44px',
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
  }),
  // The scroll padding keeps a row the keys reach out from under the sticky provider header.
  list: css.class({ minHeight: 0, overflowY: 'auto', scrollPaddingTop: '44px' }),
  // DSH's and Raycast's section headings: one quiet line naming the account and how it pays, kept in view while its
  // rows scroll under it.
  groupHead: css.class({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    backgroundColor: 'bg-raised',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    margin: 0,
    paddingInline: 1,
    paddingTop: 1.25,
    paddingBottom: 0.5,
    color: 'fg-muted',
    fontSize: 'sm',
  }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    marginTop: 0.75,
    paddingInline: 1,
    paddingBlock: 0.5,
    borderRadius: 'md',
    backgroundColor: 'accent-subtle',
    color: 'accent-ink',
    fontSize: 'sm',
  }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    width: '100%',
    minHeight: '38px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    // DSH's highlighted row: a ring as well as the fill, so the keyboard's place reads without colour alone.
    '&[data-active="true"]': { backgroundColor: 'bg-active', outlineWidth: '1px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    _disabled: { color: 'fg-subtle', cursor: 'default' },
    phone: { minHeight: '44px' },
  }),
  name: css.class({ flex: 1, minWidth: 0, fontWeight: 'medium' }),
  // The model's name gives way last: the account tag shrinks first.
  rowName: css.class({ flex: '1 0 auto', minWidth: 0, maxWidth: '60%', fontWeight: 'medium' }),
  // DSH's row tag: the account it would run on, then what is left. It takes the room the name leaves, so a short model
  // name shows the whole account ("Claude Pro · Personal", council r3) and a long one cuts the tag, never the name.
  rowAccount: css.class({ flex: '0 1 auto', minWidth: 0, marginLeft: 'auto', color: 'fg-muted', fontSize: 'sm' }),
  chips: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  // One account per line, DSH's account buttons with NOTREcode's radii: the picked one bordered in the accent. A name and
  // its state that do not fit on one line wrap the state under the name, never cut the name (council r3: "Claude Pro ·
  // Perso…").
  chip: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 1,
    rowGap: 0.25,
    minHeight: '36px',
    paddingInline: 1.25,
    paddingBlock: 0.5,
    boxSizing: 'border-box',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    _disabled: { color: 'fg-subtle', cursor: 'default' },
    '&[aria-checked="true"]': { borderColor: 'accent', backgroundColor: 'accent-subtle' },
    '&[data-spent]': { color: 'fg-muted' },
    // The second press runs it: the chip reads as the action it now is.
    '&[data-confirm]': { borderColor: 'warning', color: 'fg', backgroundColor: 'warning-subtle' },
    phone: { minHeight: '44px' },
  }),
  chipName: css.class({ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }),
  // The phone's details, under the picked row inside the list.
  inlineDetails: css.class({ display: 'flex', flexDirection: 'column', gap: 1.25, paddingInline: 1, paddingBlock: 1.25 }),
  quota: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', '&[data-spent]': { color: 'warning-ink' } }),
  chipQuota: css.class({ marginLeft: 'auto' }),
  mark: css.class({ display: 'grid', flex: 'none', placeItems: 'center', width: '16px', color: 'fg' }),
  // The details pane.
  head: css.class({ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1.25, rowGap: 0.25, alignItems: 'center' }),
  title: css.class({ margin: 0, minWidth: 0, fontSize: 'lg', fontWeight: 'semibold', color: 'fg' }),
  headLine: css.class({ gridColumn: '2', margin: 0, color: 'fg-muted', fontSize: 'md' }),
  inUse: css.class({ gridColumn: '2', display: 'inline-flex', alignItems: 'center', gap: 0.5, margin: 0, color: 'fg', fontSize: 'sm' }),
  /** The group and In use: two lines beside the mark, one line on a phone so the account chips stay in view. */
  headMeta: css.class({
    gridColumn: '2',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0.25,
    phone: { flexDirection: 'row', alignItems: 'center', gap: 1.5 },
  }),
  /**
   * Use for new threads and its done state share one box, so the press never moves Account: the button is a quiet bordered
   * text button whose edge lines up with In use; done, the box drops its border and reads like In use, with its check.
   */
  start: css.class({ gridColumn: '2', justifySelf: 'start', marginTop: 0.5 }),
  startButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: '28px',
    boxSizing: 'border-box',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'sans',
    fontSize: 'sm',
    fontWeight: 'medium',
    lineHeight: 'none',
    cursor: 'pointer',
    transitionProperty: 'background-color, color, border-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _disabled: { opacity: 0.5, cursor: 'not-allowed' },
    phone: { minHeight: '44px' },
    touch: { minHeight: '44px' },
  }),
  startDone: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    margin: 0,
    color: 'fg',
    fontSize: 'sm',
    phone: { minHeight: '44px' },
    touch: { minHeight: '44px' },
  }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75 }),
  sectionHead: css.class({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 1,
    margin: 0,
    fontSize: 'md',
    fontWeight: 'medium',
    color: 'fg',
  }),
  sectionNote: css.class({ color: 'fg-muted', fontSize: 'sm', fontWeight: 'normal' }),
  // DSH's segmented control: one track, the chosen segment raised on it.
  segments: css.class({ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: '1fr', padding: 0.5, borderRadius: 'md', backgroundColor: 'bg-hover' }),
  segment: css.class({
    minHeight: '32px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    '&[aria-checked="true"]': { backgroundColor: 'bg-raised', color: 'fg', fontWeight: 'medium', boxShadow: 'control' },
    phone: { minHeight: '44px' },
  }),
  fix: css.class({ alignSelf: 'flex-start', marginInline: 1, marginBottom: 1.25 }),
  addFallback: css.class({
    minHeight: '44px',
    paddingInline: 1,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { minHeight: '44px', paddingInline: 1 },
  }),
  fallbackRow: css.class({ display: 'flex', alignItems: 'center', gap: 1, fontSize: 'md' }),
  remove: css.class({
    marginLeft: 'auto',
    minWidth: '28px',
    minHeight: '28px',
    border: 0,
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minWidth: '44px', minHeight: '44px' },
  }),
  empty: css.class({ marginBlock: 1.25, marginInline: 1, color: 'fg-subtle', fontSize: 'sm' }),
}

/** The efforts `agent.run` accepts, and the provider's own default (`''` sends none), with DSH's short names. */
const efforts = [
  { value: '', label: 'Auto', title: 'The provider decides how long the model thinks' },
  { value: 'low', label: 'Low', title: 'Cheapest and fastest' },
  { value: 'medium', label: 'Medium', title: 'Balanced' },
  { value: 'high', label: 'High', title: 'Spends the most output tokens and time on reasoning' },
] as const

const rowId = (rowKey: string) => `model-option-${encodeURIComponent(rowKey)}`

/**
 * The search field: it takes the focus as the panel appears, from whichever control opened it. A touch screen leaves it
 * alone: its keyboard would rise over the sheet's rows before the person chose to search them.
 */
const PickerSearch = Html.ref('PickerSearch', 'input')

const touchScreen = (): boolean => globalThis.matchMedia?.('(hover: none)').matches ?? false

const selectedRow = (row: PickerRow, facts: PickerFacts) =>
  !row.listModels && Picker.names(row, facts.model) && (row.agentId === '' || row.agentId === facts.agent)

/** Whether a row is what threads with no pick start on (the installation's route). */
const usedForNew = (row: PickerRow, startRoute: PickedRoute | null) => startRoute !== null && Picker.names(row, startRoute.model)

/** The account a row names: one the search names, else the thread's own on its picked model, else the best usable one. */
const payerOf = (row: PickerRow, facts: PickerFacts, query: string) => Picker.shownAccount(row, selectedRow(row, facts) ? facts.account : '', query)

/** The route Use for new threads writes: the row's model, on the account and effort the details show. */
const startRouteOf = (row: PickerRow, model: PickerModel): PickedRoute | undefined => {
  const effort = selectedRow(row, model.facts) ? model.facts.effort : ''
  const payer = payerOf(row, model.facts, model.query)
  return Option.getOrUndefined(decodeRoute({ model: Picker.runnableId(row), account: payer?.id ?? null, effort: effort === '' ? null : effort }))
}

/** What an account chip says about paying: percent left, "quota unknown" for a key, or why it cannot run now. */
const chipQuota = (account: PickerAccount, confirming: boolean) => {
  if (account.unavailable === 'Spent') {
    const resets = account.reset === null ? '' : ` · resets ${resetDay.format(account.reset)}`
    return confirming ? `Use anyway?${resets}` : `Spent${resets}`
  }
  if (account.unavailable !== '') return account.unavailable
  return account.left === null ? 'quota unknown' : `${Math.floor(account.left)}% left`
}

// The day is enough to plan around and keeps the account's name readable beside it; the chip's tooltip has the time.
const resetDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const resetTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/**
 * What a row says about paying, short: percent left, "quota unknown" for a key, why its account cannot run, "local" for
 * a model no account pays for, "account unknown" for a CLI whose accounts could not be read.
 */
const rowQuota = (row: PickerRow, payer: PickerAccount | undefined): string => {
  if (payer !== undefined) {
    if (payer.unavailable !== '') return payer.unavailable
    return payer.left === null ? 'quota unknown' : `${Math.floor(payer.left)}%`
  }
  const first = row.accounts[0]
  if (first !== undefined) return first.unavailable === '' ? 'quota unknown' : first.unavailable
  return row.agentId === '' ? 'local' : 'account unknown'
}

/** A phone draws the details inside the list, under the picked row, so the list keeps the sheet. */
const phoneScreen = (): boolean => globalThis.matchMedia?.('(max-width: 767px)').matches ?? false

const listed = (model: PickerModel) => {
  const groups = Picker.groups(Picker.rows({ ...model.catalog, query: model.query }))
  const rows = groups.flatMap(group => group.rows)
  const active =
    rows.find(row => row.available && row.key === model.active) ??
    rows.find(row => row.available && selectedRow(row, model.facts)) ??
    rows.find(row => row.available)
  return { rows, active: active?.key ?? '', groups }
}

/**
 * What an empty list says: still loading, nothing matching the search, or no account that can run a model yet. With
 * nothing to run, the button opens the section a plugin declares fixes it; with no such plugin on, the host command.
 */
const emptyText = (input: { readonly loading: boolean; readonly query: string; readonly fixable: boolean }) => {
  if (input.loading) return 'Loading…'
  if (input.query.trim() !== '') return 'No models or accounts match.'
  return input.fixable ? 'No model can run yet.' : 'No model can run yet: add an AI account with notre accounts add on the host.'
}

/** The card the slot hangs it from is `composer-card<scope>`; the model chip that opens it is `model-chip<scope>`. */
const scopeOf = (anchor: string) => (anchor.startsWith('composer-card') ? anchor.slice('composer-card'.length) : '')

const closed = IslandEvents.RunCommand({ command: 'composer.popover', input: { item: '' } })

/** The page shows the pick on the thread's chip (`page.picker.applied`); `close: false` keeps the picker open. */
const appliedEvent = (applied: Applied) => IslandEvents.RunCommand({ command: 'picker.applied', input: { ...applied } })

/**
 * What a row's pick does: it runs on the account the row names. A spent one (a search named it) asks first, as its chip
 * does: the first press or Enter shows "Use anyway?" on its chip, the second runs on it.
 */
const rowPick = (model: PickerModel, key: string) => {
  const row = listed(model).rows.find(each => each.key === key)
  const payer = row === undefined ? undefined : payerOf(row, model.facts, model.query)
  if (payer?.unavailable !== 'Spent') return { confirm: '', run: true, account: null }
  if (model.confirmSpent !== payer.id) return { confirm: payer.id, run: false, account: null }
  return { confirm: '', run: true, account: payer.id }
}

/**
 * A pick of row `key`: a CLI nobody read reads its models; any other row becomes the thread's route, written first when
 * the thread exists (a new thread takes it with its first message), then shown on the page.
 */
const ran = (input: { readonly model: PickerModel; readonly key: string; readonly effort: string | null; readonly account: string | null }) => {
  const model = input.model
  const row = Picker.rows({ ...model.catalog, query: '' }).find(candidate => candidate.key === input.key)
  if (row === undefined || !row.available || model.savingRoute) return { _tag: 'Nothing' as const }
  if (row.listModels) return { _tag: 'ReadModels' as const }
  const picked = Picker.choiceOf({
    row,
    account: input.account ?? undefined,
    currentAgent: model.facts.agent,
    selectedAccount: model.facts.account,
    query: model.query,
    agents: model.catalog.agents,
  })
  const effort = Option.getOrNull(decodeEffort(input.effort ?? model.facts.effort))
  const route = Option.getOrUndefined(decodeRoute({ model: picked.model, account: picked.account || null, effort }))
  if (route === undefined) return { _tag: 'Nothing' as const }
  const applied = {
    agent: picked.agentId,
    model: picked.model,
    account: picked.account,
    accountName: picked.accountName,
    effort: effort ?? '',
    close: input.effort === null,
  }
  return { _tag: 'Route' as const, route, applied }
}

/** What the thread runs with once a pick is shown: the details mark it In use while the picker stays open (an effort). */
const shownFacts = (facts: PickerFacts, applied: Applied): PickerFacts => ({
  ...facts,
  agent: applied.agent,
  model: applied.model,
  account: applied.account,
  effort: applied.effort,
})

/** One path for every pick (a row, Enter, an account chip, an effort): the `Ran` branch decides what it means. */
const RanPick = Command.make(
  'models-picker/Ran',
  { args: { key: Schema.String, effort: Schema.NullOr(Schema.String), account: Schema.NullOr(Schema.String) } },
  args => Effect.succeed(PickerMessage.Ran(args)),
)

const PickerDef = Html.component({ name: 'ModelPicker', model: PickerModel, message: PickerMessage, events: IslandEvents })

export const PickerNoDeps = PickerDef.make({
  init: $ => {
    const opened = $.set({
      facts: noFacts,
      catalog: emptyCatalog,
      readModels: false,
      loading: true,
      catalogError: '',
      active: '',
      reveal: '',
      query: '',
      chains: [],
      addingFallbackTo: '',
      startRoute: null,
      savingStart: false,
      savingRoute: false,
      error: '',
      fix: null,
      confirmSpent: '',
    }).run(ReadFacts.make(), LoadDetails.make(), LoadFix.make())
    return touchScreen() ? opened : opened.run(HtmlCommand.focus(PickerSearch, () => PickerMessage.Focused()))
  },
  update: {
    GotFacts: ($, { facts }) => $.evolve({ facts }).run(LoadCatalog.make({ host: hostOf(facts.threadId), read: false, readModels: $.model.readModels })),
    LoadedCatalog: ($, { catalog, read }) => {
      const next = $.evolve({ catalog, loading: false, catalogError: '' })
      // The catalog landed: the picked route may sit below the fold, so it scrolls into view once.
      const revealed = $.model.loading ? next.evolve({ reveal: listed({ ...$.model, catalog }).active }) : next
      // The providers' own lists come second: the picker shows what is known at once, then what the providers answered.
      return read ? revealed : revealed.run(LoadCatalog.make({ host: hostOf($.model.facts.threadId), read: true, readModels: false }))
    },
    // A read that fails leaves the first answer on screen: the providers' kept lists are still a full catalog.
    CatalogFailed: ($, { message, read }) => (read ? $ : $.evolve({ loading: false, catalogError: message })),
    Typed: ($, { value }) => $.evolve({ query: value, active: '', reveal: '' }),
    PressedKey: ($, { key }) => {
      if (key === 'Escape') return $.model.addingFallbackTo === '' ? $.emit(closed) : $.evolve({ addingFallbackTo: '' })
      const { rows, active } = listed($.model)
      if (key === 'Enter') {
        if (active === '') return $
        if ($.model.addingFallbackTo === '') {
          const pick = rowPick($.model, active)
          const next = $.evolve({ confirmSpent: pick.confirm })
          return pick.run ? next.run(RanPick.make({ key: active, effort: null, account: pick.account })) : next
        }
        const fallback = rows.find(row => row.key === active)?.model
        if (fallback === undefined || fallback === $.model.addingFallbackTo) return $
        const chains = withFallback({ chains: $.model.chains, model: $.model.addingFallbackTo, fallback, remove: false })
        return $.evolve({ chains, addingFallbackTo: '', error: '' }).run(SaveChains.make({ chains }))
      }
      const next = Picker.nextKey(rows, active, key === 'ArrowDown' ? 1 : -1)
      return next === '' ? $ : $.evolve({ reveal: next, active: next })
    },
    Picked: ($, { key }) => {
      if ($.model.addingFallbackTo === '') {
        const pick = rowPick($.model, key)
        const next = $.evolve({ confirmSpent: pick.confirm })
        return pick.run ? next.run(RanPick.make({ key, effort: null, account: pick.account })) : next
      }
      const row = Picker.rows({ ...$.model.catalog, query: '' }).find(each => each.key === key)
      if (row === undefined || row.model === '' || row.model === $.model.addingFallbackTo) return $.evolve({ addingFallbackTo: '' })
      const chains = withFallback({ chains: $.model.chains, model: $.model.addingFallbackTo, fallback: row.model, remove: false })
      return $.evolve({ chains, addingFallbackTo: '', error: '' }).run(SaveChains.make({ chains }))
    },
    // A touch screen fires mouseenter on the tapped row: only a real pointer moves the details pane.
    Hovered: ($, { key }) => (key === $.model.active || touchScreen() ? $ : $.evolve({ confirmSpent: '', reveal: '', active: key })),
    PickedAccount: ($, { key, account }) => {
      const payer = listed($.model)
        .rows.find(row => row.key === key)
        ?.accounts.find(each => each.id === account)
      if (payer === undefined) return $
      if (payer.unavailable === 'Spent' && $.model.confirmSpent !== account) return $.evolve({ confirmSpent: account })
      return $.evolve({ confirmSpent: '' }).run(RanPick.make({ key, effort: null, account }))
    },
    // The effort row keeps the picker open: the model is the next thing a person often changes.
    PickedEffort: ($, { effort }) => {
      const { rows, active } = listed($.model)
      const shown = rows.find(row => row.key === active && row.available)
      if (shown === undefined || shown.listModels) return $
      const account = selectedRow(shown, $.model.facts) && $.model.facts.account !== '' ? $.model.facts.account : null
      return $.run(RanPick.make({ key: shown.key, effort, account }))
    },
    Ran: ($, { key, effort, account }) => {
      const outcome = ran({ model: $.model, key, effort, account })
      if (outcome._tag === 'Nothing') return $
      const thread = $.model.facts.threadId
      if (outcome._tag === 'ReadModels')
        return $.evolve({ readModels: true, loading: true }).run(LoadCatalog.make({ host: hostOf(thread), read: false, readModels: true }))
      if (thread === '') return $.evolve({ facts: shownFacts($.model.facts, outcome.applied) }).emit(appliedEvent(outcome.applied))
      return $.evolve({ savingRoute: true, error: '' }).run(SaveThreadRoute.make({ thread, route: outcome.route, applied: outcome.applied }))
    },
    Dismissed: $ => $.emit(closed),
    Focused: $ => $,
    LoadedDetails: ($, { chains, startRoute }) => $.evolve({ chains, startRoute }),
    SavedThreadRoute: ($, { applied, error }) => {
      const next = $.evolve({ savingRoute: false, error })
      if (error !== '') return next
      return next.evolve({ facts: shownFacts($.model.facts, applied) }).emit(appliedEvent(applied))
    },
    PressedUseForNew: $ => {
      const { rows, active } = listed($.model)
      const shown = rows.find(row => row.key === active && row.available && !row.listModels)
      if (shown === undefined || $.model.savingStart) return $
      const route = startRouteOf(shown, $.model)
      if (route === undefined || usedForNew(shown, $.model.startRoute)) return $
      return $.evolve({ savingStart: true, error: '' }).run(SaveStartRoute.make({ route }))
    },
    // Use for new threads names what new threads start on: the model this browser kept for new threads gives way to it.
    SavedStartRoute: ($, { startRoute, error }) => {
      const next = $.evolve({ startRoute, error, savingStart: false })
      return error === '' ? next.emit(IslandEvents.RunCommand({ command: 'picker.newthreads', input: {} })) : next
    },
    ToggledAddFallback: ($, { on }) => {
      const { rows, active } = listed($.model)
      const shown = rows.find(row => row.key === active)
      return $.evolve({ addingFallbackTo: on && shown !== undefined ? shown.model : '' })
    },
    RemovedFallback: ($, { model }) => {
      const { rows, active } = listed($.model)
      const shown = rows.find(row => row.key === active)
      if (shown === undefined) return $
      const chains = withFallback({ chains: $.model.chains, model: shown.model, fallback: model, remove: true })
      return $.evolve({ chains, error: '' }).run(SaveChains.make({ chains }))
    },
    SavedChains: ($, { chains, error }) => $.evolve({ chains, error }),
    PressedFix: ($, { section }) => $.emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section } })),
    GotFix: ($, { fix }) => $.evolve({ fix }),
  },
  view: (h, model) => {
    const scope = scopeOf(model.facts.anchor)
    const { rows, active, groups } = listed(model)
    const fix = !rows.some(row => row.available) && !model.loading && model.query.trim() === '' ? model.fix : null
    const compact = phoneScreen()
    const rowView = (row: PickerRow) => {
      const isSelected = selectedRow(row, model.facts)
      const payer = payerOf(row, model.facts, model.query)
      return h.button
        .key(row.key)
        .attr('id', rowId(row.key))
        .attr('type', 'button')
        .attr('role', 'option')
        .attr('tabindex', '-1')
        .attr('aria-selected', String(isSelected))
        .attr('aria-label', payer === undefined ? row.label : `${row.label}, ${payer.name}`)
        .class(styles.row)
        .attr('data-value', row.key)
        .attr('data-active', String(row.key === active))
        .attr('data-selected', String(isSelected))
        .attr('data-tip', row.model)
        .disabled(!row.available)
        .on('click', PickerMessage.Picked({ key: row.key }))
        .on('mouseenter', PickerMessage.Hovered({ key: row.key }))
        .children(
          h.span.class(styles.mark).children(providerIcon(h, { agent: row.agentId, provider: row.provider, model: row.model })),
          h.span.class(classes(styles.rowName, truncate)).children(row.label),
          ...(payer === undefined || row.listModels
            ? []
            : [h.span.class(classes(styles.rowAccount, truncate)).attr('data-part', 'row-account').children(payer.name)]),
          ...(row.listModels ? [] : [h.span.class(styles.quota).attr('data-part', 'row-left').children(rowQuota(row, payer))]),
          h.span
            .class(classes(iconMasks.check, styles.mark))
            .style({ visibility: isSelected ? 'visible' : 'hidden' })
            .attr('aria-hidden', 'true'),
        )
    }
    const shown = rows.find(row => row.key === active)
    const selectedEffort = shown !== undefined && selectedRow(shown, model.facts) ? model.facts.effort : ''
    // Nothing the keys can land on (every account signed out, council r3): the pane names the provider and why, and its one
    // step opens the section that signs an account in, or names the host command when no plugin does.
    const blocked = rows.find(row => !row.available)
    const signIn = () =>
      blocked === undefined
        ? []
        : [
            h.div
              .attr('id', 'picker-signin')
              .class(styles.head)
              .children(
                h.span.class(styles.mark).children(providerIcon(h, { agent: blocked.agentId, provider: blocked.provider, model: blocked.model })),
                h.h2.class(classes(styles.title, truncate)).children(blocked.group),
                h.p.class(styles.headLine).children(blocked.accounts[0]?.unavailable || 'No account'),
                model.fix === null
                  ? h.p.class(styles.headLine).children('Sign an account in with notre accounts add on the host.')
                  : h.button
                      .attr('type', 'button')
                      .attr('id', 'picker-signin-button')
                      .class(classes(styles.startButton, styles.start))
                      .attr('data-tip', `Open ${model.fix.title}`)
                      .on('click', PickerMessage.PressedFix({ section: model.fix.section }))
                      .children('Sign in…'),
              ),
          ]
    const details = () => {
      if (shown === undefined) return signIn()
      if (shown.listModels)
        return [
          h.div
            .attr('id', 'picker-details-head')
            .class(styles.head)
            .children(
              h.span.class(styles.mark).children(providerIcon(h, { agent: shown.agentId, provider: '', model: '' })),
              h.h2.class(classes(styles.title, truncate)).children(shown.agentId),
              h.p.class(styles.headLine).children(model.readModels ? 'Reading models…' : 'Models not read yet'),
            ),
        ]
      const chain = model.chains.find(each => each[0] === shown.model)?.slice(1) ?? []
      const shownPayer = payerOf(shown, model.facts, model.query)
      // Fallbacks are the models plugin's: a CLI agent's model never goes through `models.fallbacks`.
      const native = shown.provider !== ''
      return [
        h.div
          .attr('id', 'picker-details-head')
          .class(styles.head)
          .children(
            h.span.class(styles.mark).children(providerIcon(h, { agent: shown.agentId, provider: shown.provider, model: shown.model })),
            h.h2.class(classes(styles.title, truncate)).children(shown.label),
            h.div
              .class(styles.headMeta)
              .children(
                h.p.class(styles.headLine).children(shown.group),
                ...(selectedRow(shown, model.facts)
                  ? [h.p.class(styles.inUse).children(h.span.class(iconMasks.check).attr('aria-hidden', 'true'), 'In use')]
                  : []),
              ),
            usedForNew(shown, model.startRoute)
              ? h.p
                  .attr('id', 'picker-start')
                  .class(classes(styles.startDone, styles.start))
                  .attr('data-tip', 'Threads with no pick of their own start on it')
                  .children(h.span.class(iconMasks.check).attr('aria-hidden', 'true'), 'Used for new threads')
              : h.button
                  .attr('type', 'button')
                  .attr('id', 'picker-start')
                  .class(classes(styles.startButton, styles.start))
                  .attr('data-tip', 'Threads with no pick of their own start on it')
                  .disabled(model.savingStart || !shown.available)
                  .on('click', PickerMessage.PressedUseForNew())
                  .children(model.savingStart ? 'Saving…' : 'Use for new threads'),
          ),
        ...(shown.accounts.length === 0
          ? []
          : [
              h.div.class(styles.section).children(
                h.p.class(styles.sectionHead).children('Account'),
                h.div
                  .attr('id', 'picker-accounts')
                  .class(styles.chips)
                  .attr('role', 'radiogroup')
                  .attr('aria-label', 'Account')
                  .children(
                    ...shown.accounts.map(account =>
                      h.button
                        .key(account.id)
                        .attr('type', 'button')
                        .attr('role', 'radio')
                        .attr('data-account', account.id)
                        .attr('aria-checked', String(account.id === shownPayer?.id))
                        .attr('data-spent', account.unavailable === 'Spent' ? '' : undefined)
                        .attr('data-confirm', model.confirmSpent === account.id ? '' : undefined)
                        .attr('data-tip', account.reset === null ? account.name : `${account.name} · resets ${resetTime.format(account.reset)}`)
                        .class(styles.chip)
                        .disabled(account.unavailable !== '' && account.unavailable !== 'Spent')
                        .on('click', PickerMessage.PickedAccount({ key: shown.key, account: account.id }))
                        .children(
                          h.span.class(styles.chipName).children(account.name),
                          h.span.class(classes(styles.quota, styles.chipQuota)).children(chipQuota(account, model.confirmSpent === account.id)),
                        ),
                    ),
                  ),
              ),
            ]),
        h.div.class(styles.section).children(
          h.p.class(styles.sectionHead).children('Reasoning effort'),
          h.div
            .attr('id', 'picker-efforts')
            .class(styles.segments)
            .attr('role', 'radiogroup')
            .attr('aria-label', 'Reasoning effort')
            .children(
              ...efforts.map(effort =>
                h.button
                  .key(effort.value === '' ? 'default' : effort.value)
                  .attr('type', 'button')
                  .attr('role', 'radio')
                  .attr('data-effort', effort.value === '' ? 'default' : effort.value)
                  .attr('aria-checked', selectedEffort === effort.value ? 'true' : 'false')
                  .attr('data-tip', effort.title)
                  .class(styles.segment)
                  .on('click', PickerMessage.PickedEffort({ effort: effort.value }))
                  .children(effort.label),
              ),
            ),
        ),
        ...(native
          ? [
              h.div
                .class(styles.section)
                .attr('data-part', 'picker-fallbacks')
                .children(
                  h.p.class(styles.sectionHead).children(
                    h.span.children('Fallbacks', h.span.class(styles.sectionNote).children(chain.length === 0 ? ' · none' : ` · ${chain.length}`)),
                    h.button
                      .attr('type', 'button')
                      .attr('id', 'picker-add-fallback')
                      .class(styles.addFallback)
                      .attr('aria-pressed', model.addingFallbackTo === '' ? 'false' : 'true')
                      .on('click', PickerMessage.ToggledAddFallback({ on: model.addingFallbackTo === '' }))
                      .children(h.span.class(iconMasks.plus).attr('aria-hidden', 'true'), 'Add fallback'),
                  ),
                  ...chain.map(fallback =>
                    h.div
                      .key(fallback)
                      .class(styles.fallbackRow)
                      .attr('data-fallback', fallback)
                      .children(
                        providerIcon(h, { agent: '', provider: '', model: fallback }),
                        h.span.class(truncate).children(fallback),
                        h.button
                          .attr('type', 'button')
                          .class(styles.remove)
                          .attr('aria-label', `Remove fallback ${fallback}`)
                          .on('click', PickerMessage.RemovedFallback({ model: fallback }))
                          .children('×'),
                      ),
                  ),
                ),
            ]
          : []),
        ...(model.error === '' ? [] : [h.p.class(inlineError).attr('role', 'alert').children(model.error)]),
      ]
    }
    const panes = () => [
      h.div.class(styles.left).children(
        h.div.class(styles.searchRow).children(
          h.span.class(styles.searchBox).children(
            h.span.class(classes(iconMasks.search, styles.searchIcon)).attr('aria-hidden', 'true'),
            h.input
              .attr('id', 'picker-search')
              .class(styles.search)
              .attr('type', 'text')
              .attr('role', 'combobox')
              .attr('aria-controls', 'picker-list')
              .attr('aria-expanded', 'true')
              .attr('aria-autocomplete', 'list')
              .attr('aria-activedescendant', active === '' ? undefined : rowId(active))
              .attr('aria-label', 'Search models or accounts')
              .attr('placeholder', 'Search models or accounts…')
              .value(model.query)
              .on('input', ({ value }) => PickerMessage.Typed({ value }))
              .on('keydown', ({ key }) => (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' ? PickerMessage.PressedKey({ key }) : undefined), {
                preventDefault: true,
              })
              .ref(PickerSearch),
          ),
          h.button
            .attr('type', 'button')
            .attr('id', 'picker-close')
            .class(styles.close)
            .attr('aria-label', 'Close')
            .on('click', PickerMessage.Dismissed())
            .children(closeGlyph(h)),
        ),
        ...(model.addingFallbackTo === ''
          ? []
          : [
              h.div
                .attr('id', 'picker-fallback-banner')
                .class(styles.banner)
                .children(
                  h.span.class(truncate).children(`Pick a fallback for ${model.addingFallbackTo}`),
                  h.button
                    .attr('type', 'button')
                    .class(styles.addFallback)
                    .on('click', PickerMessage.ToggledAddFallback({ on: false }))
                    .children('Cancel'),
                ),
            ]),
        h.div
          .attr('id', 'picker-list')
          .onMount(RevealActiveListRow({ id: active !== '' && model.reveal === active ? rowId(active) : '' }))
          .class(styles.list)
          .attr('role', 'listbox')
          .attr('aria-label', 'Models')
          .children(
            ...groups.map(group =>
              h.div
                .key(group.key)
                .attr('role', 'group')
                .attr('aria-label', group.title)
                .attr('data-picker-group', group.key)
                .children(
                  h.p
                    .class(styles.groupHead)
                    .attr('data-part', 'picker-group-title')
                    .children(h.span.class(classes(styles.name, truncate)).attr('data-tip', group.title).children(group.title)),
                  ...group.rows.flatMap(row =>
                    compact && row.key === active
                      ? [
                          rowView(row),
                          h.div
                            .key(`details:${row.key}`)
                            .attr('id', 'picker-details')
                            .class(styles.inlineDetails)
                            .children(...details()),
                        ]
                      : [rowView(row)],
                  ),
                ),
            ),
            ...(compact && shown === undefined
              ? [
                  h.div
                    .key('signin')
                    .class(styles.inlineDetails)
                    .children(...signIn()),
                ]
              : []),
            ...(rows.length === 0
              ? [
                  h.p
                    .attr('id', 'picker-empty')
                    .class(styles.empty)
                    .children(emptyText({ loading: model.loading, query: model.query, fixable: fix !== null })),
                ]
              : []),
          ),
        ...(fix === null
          ? []
          : [
              h.button
                .attr('type', 'button')
                .attr('id', 'picker-fix')
                .class(classes(buttonClasses.secondarySm, styles.fix))
                .on('click', PickerMessage.PressedFix({ section: fix.section }))
                .children(`Open ${fix.title}`),
            ]),
        model.catalogError === ''
          ? h.p.attr('id', 'picker-error')
          : h.p.attr('id', 'picker-error').class(inlineError).attr('role', 'alert').children(model.catalogError),
      ),
      ...(compact
        ? []
        : [
            h.div
              .attr('id', 'picker-details')
              .class(styles.right)
              .children(...details()),
          ]),
    ]
    // ui-kit's Popover places it against the composer card in the top layer, so no pane clips it, and asks to close on
    // a press outside or Escape (which first cancels a fallback being picked, as the picker's own Escape always did).
    return Popover(h, {
      key: 'model-picker-popover',
      props: {
        open: true,
        id: 'model-picker-portal',
        anchor: model.facts.anchor,
        triggerId: `model-chip${scope}`,
        side: 'top',
        align: 'end',
        sideOffset: 8,
        collisionPadding: 8,
        collisionAvoidance: { side: 'none', align: 'shift' },
        // A touch open raises no keyboard over the rows; a desktop's lands in the search, its first stop.
        openMethod: touchScreen() ? 'touch' : 'mouse',
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: ({ reason }) => (reason === 'escape-key' ? PickerMessage.PressedKey({ key: 'Escape' }) : PickerMessage.Dismissed()),
        Settled: () => undefined,
      },
      view: popover =>
        h.div.attr('id', 'model-picker-layer').children(
          popover.portal(h.dialog)?.children(
            popover.backdrop(h.div.class(styles.layer)),
            popover.positioner(h.div.class(styles.positioner)).children(
              popover
                .popup(h.div)
                .attr('id', 'model-picker')
                .class(styles.panel)
                .attr('aria-label', 'Model')
                .children(...panes()),
            ),
          ),
        ),
    })
  },
})

/** The picker on Effect UI: it reads the catalog and writes the thread's route, the start route and the fallbacks. */
export const ModelPicker = PickerNoDeps.pipe(
  Component.provide([ReadFacts.layer, LoadCatalog.layer, LoadDetails.layer, LoadFix.layer, SaveThreadRoute.layer, SaveStartRoute.layer, SaveChains.layer], {
    local: true,
  }),
)

export default { component: ModelPicker, events: IslandEvents } satisfies IslandModule
