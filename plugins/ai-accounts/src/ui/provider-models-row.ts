import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { PanelParts } from '@notrecode/web-plugin/panel'
import type { ProviderModelRow, ProviderModels } from '../panel-contracts.ts'
import { AccountParts } from './parts.ts'

/**
 * The Allowed models row under a provider's group on the Accounts page (step 4 of `plans/work/provider-models.md`):
 * one line naming the models that provider allows, that every account of it follows the list — the ones added later too
 * — where the list bites beyond this app, and one `Change` control that opens the checklist in place.
 *
 * Replicated from four places rather than invented (`replicate-best`): the second line of a provider group takes the
 * head's inset and rule (`panel-list.ts`); the checklist is the models tab's own checkbox row and its fold after five
 * (`panel-models.ts`); the two modes are native radios, which the design preset paints like the kit's checkbox; a read
 * that failed is `PanelParts.failedRead`, the strip the models tab shows. No new control: a press is one
 * `accounts.models.allow` call.
 *
 * The first visual council read the two pictures and asked for four things, all here: an alias is a second name beside
 * its model, never a box of its own; the modes look like a choice; the row is two tight lines, with the refusal of a
 * turn that names no model in the line itself; and at 390 `Change` stays on the label's line while the ids take their
 * own.
 */

/** The kit folds a table after five rows (`panel-models.ts`): the checklist folds the same way. */
const foldAfter = 5

/** At most this many ids in the line; the count beside them says how many there are, and Change writes them all out. */
const lineIds = 3

const styles = {
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 0.75,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  // The label and Change on one line, the ids under them on a narrow pane; the same three cells either way, placed
  // rather than flowed, so no width leaves Change alone beside a gap.
  line: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    alignItems: 'baseline',
    columnGap: 1,
    paneCompact: { gridTemplateColumns: 'minmax(0, 1fr) auto', rowGap: 0.25 },
  }),
  label: css.class({ gridColumn: '1', gridRow: '1', fontSize: '3xs', fontWeight: 'medium', color: 'fg-muted', whiteSpace: 'nowrap' }),
  words: css.class({
    gridColumn: '2',
    gridRow: '1',
    minWidth: 0,
    fontSize: 'xs',
    fontWeight: 'medium',
    color: 'fg',
    overflowWrap: 'anywhere',
    paneCompact: { gridColumn: '1 / -1', gridRow: '2' },
  }),
  modelIds: css.class({ fontFamily: 'mono', fontSize: '2xs', fontWeight: 'normal' }),
  change: css.class({ gridColumn: '3', gridRow: '1', justifySelf: 'end', flex: 'none', paneCompact: { gridColumn: '2', gridRow: '1' } }),
  /** What follows the ids: one sentence, so a wrapped line never starts with a dangling separator. */
  follows: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  outOfSync: css.class({ fontWeight: 'medium', color: 'warning-ink' }),
  note: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  editor: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  title: css.class({ margin: 0, fontSize: 'xs', fontWeight: 'medium', color: 'fg' }),
  modes: css.class({ display: 'flex', flexDirection: 'column', gap: 0, margin: 0, padding: 0, borderWidth: 0 }),
  mode: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    fontSize: 'xs',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  checklist: css.class({ display: 'flex', flexDirection: 'column', gap: 0, margin: 0, padding: 0, listStyle: 'none' }),
  check: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    fontSize: 'xs',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  checkId: css.class({ fontFamily: 'mono', fontSize: '2xs', overflowWrap: 'anywhere' }),
  also: css.class({ fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  caption: css.class({ margin: 0, paddingTop: 0.5, fontSize: '2xs', color: 'fg-muted' }),
  fold: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: '2xs',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  actions: css.class({ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }),
}

/** The list as the row's one line reads it: the ids a person reads first, then how many there are in all. */
const providerListWords = (provider: ProviderModels): string => {
  if (provider.list === null) return 'every model, including the ones it ships later'
  const ids = provider.models.filter(model => model.allowed).map(model => model.id)
  const shown = ids.slice(0, lineIds).join(', ')

  return ids.length > lineIds ? `${shown} and ${ids.length - lineIds} more` : shown
}

/** Where the list bites beyond this app: the Claude profile file, or nowhere but here. */
const enforcementWords = (provider: ProviderModels): string =>
  provider.enforcedBy === 'claude-profile' ? 'also in Claude Code' : 'applies inside NOTREcode only'

/** The ids a checklist starts from when nobody set a list: the models this provider's CLI offers now. */
const offeredIds = (provider: ProviderModels): ReadonlyArray<string> => provider.models.filter(model => model.offered).map(model => model.id)

/** One model of the checklist, with the aliases that are second names for it. */
interface ChecklistModel {
  readonly row: ProviderModelRow
  /** `opus` beside `claude-opus-5-6`: a name, never a box of its own. */
  readonly aliases: ReadonlyArray<string>
}

/**
 * The checklist's models: what the CLI offers now first, then the ids it no longer offers, with every alias folded beside
 * the model it names. An alias whose model is not in the list is kept as its own row, so nothing disappears.
 */
const checklistModels = (provider: ProviderModels): ReadonlyArray<ChecklistModel> => {
  const named = new Set(provider.models.map(model => model.id))
  const aliases = new Map<string, Array<string>>()
  for (const model of provider.models) {
    if (model.aliasOf === null || !named.has(model.aliasOf)) continue
    aliases.set(model.aliasOf, [...(aliases.get(model.aliasOf) ?? []), model.id])
  }
  const own = provider.models.filter(model => model.aliasOf === null || !named.has(model.aliasOf))
  const rowsOf = (offered: boolean) => own.filter(model => model.offered === offered).map(row => ({ row, aliases: aliases.get(row.id) ?? [] }))

  return [...rowsOf(true), ...rowsOf(false)]
}

/** The checklist as a person left it open, and what it writes: `every` takes the list away, `only` states one. */
interface ProviderEditorDraft {
  readonly mode: 'every' | 'only'
  readonly ids: ReadonlyArray<string>
  readonly expanded: boolean
}

interface ProviderModelsRowInput<M> {
  readonly kind: ProviderModels['kind']
  /** The provider's answer, or null while the first read runs. */
  readonly provider: ProviderModels | null
  /** Why the list could not be read, or empty. */
  readonly failed: string
  /** The opened checklist, or null while the row is closed. */
  readonly editor: ProviderEditorDraft | null
  readonly saving: boolean
  readonly onRead: () => M
  readonly onOpen: () => M
  readonly onClose: () => M
  readonly onMode: (mode: 'every' | 'only') => M
  readonly onTick: (id: string) => M
  readonly onFold: () => M
  readonly onSave: () => M
}

const checkLine = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>, model: ChecklistModel) =>
  h.li.key(model.row.id).children(
    h.label
      .class(styles.check)
      .attr('data-provider-model', model.row.id)
      .children(
        h.input
          .attr('type', 'checkbox')
          .attr('id', `provider-model-${input.kind}-${model.row.id}`)
          .attr('data-provider-check', model.row.id)
          .checked(input.editor?.ids.includes(model.row.id) === true)
          .on('change', input.onTick(model.row.id)),
        h.span.class(styles.checkId).children(model.row.id),
        model.aliases.length > 0 && h.span.class(styles.also).children(`also ${model.aliases.join(', ')}`),
        !model.row.offered && h.span.class(styles.also).children('no longer offered'),
      ),
  )

const checklist = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>, provider: ProviderModels) => {
  const models = checklistModels(provider)
  const visible = input.editor?.expanded === true ? models : models.slice(0, foldAfter)
  const kept = models.slice(foldAfter)
  const keptAllowed = kept.filter(model => model.row.allowed).length
  const gone = visible.filter(model => !model.row.offered)

  return h.div.class(styles.editor).children(
    h.ul
      .class(styles.checklist)
      .attr('data-provider-checklist', input.kind)
      .children(
        ...visible.filter(model => model.row.offered).map(model => checkLine(h, input, model)),
        gone.length > 0 && h.li.key('gone').children(h.p.class(styles.caption).children(`No longer offered by the ${AccountParts.kindLabels[input.kind]} CLI`)),
        ...gone.map(model => checkLine(h, input, model)),
      ),
    models.length > foldAfter &&
      h.button
        .attr('type', 'button')
        .attr('aria-expanded', String(input.editor?.expanded === true))
        .attr('data-provider-fold', input.kind)
        .class(styles.fold)
        .on('click', input.onFold())
        .children(
          input.editor?.expanded === true
            ? '▾ Show fewer models'
            : `▸ Show ${models.length - foldAfter} more models${keptAllowed === 0 ? '' : `, ${keptAllowed} allowed`}`,
        ),
  )
}

/** The ids, and Change at the far end: the one control the row carries. */
const setLine = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>, provider: ProviderModels) =>
  h.div.class(styles.line).children(
    h.span.class(styles.label).children('Allowed models'),
    h.span
      .class(styles.words)
      .attr('data-provider-words', input.kind)
      .children(provider.list === null ? providerListWords(provider) : h.span.class(styles.modelIds).children(providerListWords(provider))),
    h.button
      .attr('type', 'button')
      .attr('aria-expanded', 'false')
      .attr('data-provider-change', input.kind)
      .class(buttonClasses.ghostSm, styles.change)
      .on('click', input.onOpen())
      .children('Change'),
  )

/**
 * What the list means, under the ids: how many of how many models, that every account of the provider follows it — the
 * ones added later too — where it bites, and the rule a list brings with it. One sentence, so a narrow line wraps as
 * prose instead of leaving a separator alone on its own line. With no list there is nothing to count and no rule: every
 * model, and the ones the CLI ships later, run as they always did.
 */
const followLine = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>, provider: ProviderModels, name: string) =>
  h.p
    .class(styles.follows)
    .attr('data-provider-counts', input.kind)
    .children(
      ...(provider.list === null
        ? [`every ${name} account may run them, and the ones added later`]
        : [
            `${provider.counts.allowed} of ${provider.counts.offered} models`,
            ' · ',
            `every ${name} account follows this list, and the ones added later`,
            ' · ',
            'a turn that names no model runs one of these',
          ]),
      ' · ',
      h.span.attr('data-provider-enforced', provider.enforcedBy).children(enforcementWords(provider)),
      ...(provider.outOfSync > 0
        ? [
            ' · ',
            h.span
              .class(styles.outOfSync)
              .attr('data-provider-out-of-sync', input.kind)
              .children(provider.outOfSync === 1 ? '1 account out of sync' : `${provider.outOfSync} accounts out of sync`),
          ]
        : []),
    )

/** The two modes, as radios: the design preset paints them, and an unpicked option reads as a choice, not a caption. */
const modes = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>, name: string) => {
  const one = (value: 'every' | 'only', label: string) =>
    h.label
      .key(value)
      .class(styles.mode)
      .children(
        h.input
          .attr('type', 'radio')
          .attr('name', `provider-mode-${input.kind}`)
          .attr('id', `provider-mode-${input.kind}-${value}`)
          .attr('data-provider-mode', value)
          .checked(input.editor?.mode === value)
          .on('change', input.onMode(value)),
        label,
      )

  return h
    .fieldset()
    .attr('data-provider-modes', input.kind)
    .class(styles.modes)
    .children(
      h.legend().class(styles.title).children(`Models allowed for ${name}`),
      one('every', 'Every model, including new ones'),
      one('only', 'Only selected'),
    )
}

/**
 * What the list a person is about to save applies to, beside Save: the council's own first ask, since a change made here
 * reaches every account of the provider and, for Claude, the CLI's own profile too. A person changing one setting should
 * never learn that from a terminal afterwards.
 */
const reach = <M>(h: Html.H<M>, provider: ProviderModels, name: string) =>
  h.p
    .class(styles.note)
    .attr('data-provider-reach', provider.kind)
    .children(
      `Applies to every ${name} account, the ones added later too`,
      provider.enforcedBy === 'claude-profile' ? ', and to Claude Code itself.' : '. Inside NOTREcode only: no CLI file carries it.',
    )

/** The opened list: the two modes, the ids, what the change would leave, then Save and Cancel. */
const openList = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>, provider: ProviderModels, name: string) => {
  const draft = input.editor
  if (draft === null) return []

  return [
    h.div.class(styles.editor).children(
      modes(h, input, name),
      draft.mode === 'every'
        ? h.p.class(styles.note).children(`Every model the ${name} CLI offers, and the ones ${name} ships later.`)
        : checklist(h, input, provider),
      draft.mode === 'only' &&
        h.p
          .class(styles.note)
          .attr('data-provider-count', input.kind)
          .children(
            draft.ids.length === 0
              ? 'A list with no model would refuse every turn: tick one model, or turn this provider’s accounts off instead.'
              : `${draft.ids.length} of ${provider.counts.offered} models allowed · a turn that names no model runs one of these`,
          ),
      reach(h, provider, name),
      h.div.class(styles.actions).children(
        h.button
          .attr('type', 'button')
          .attr('data-provider-save', input.kind)
          .attr('disabled', input.saving || (draft.mode === 'only' && draft.ids.length === 0) ? '' : undefined)
          .class(buttonClasses.primarySm)
          .on('click', input.onSave())
          .children(input.saving ? 'Saving…' : 'Save'),
        h.button.attr('type', 'button').attr('data-provider-cancel', input.kind).class(buttonClasses.ghostSm).on('click', input.onClose()).children('Cancel'),
      ),
    ),
  ]
}

/** One provider's allowed models: its line, what the list means, and the checklist a person opens to change it. */
const providerModelsRow = <M>(h: Html.H<M>, input: ProviderModelsRowInput<M>) => {
  const name = AccountParts.kindLabels[input.kind]
  const provider = input.provider
  if (provider === null)
    return h
      .div()
      .attr('data-provider-models', input.kind)
      .class(styles.row)
      .children(
        input.failed === ''
          ? h.p.class(styles.note).attr('role', 'status').children('Reading the allowed models…')
          : PanelParts.failedRead(h, {
              title: `Couldn’t read which models ${name} allows.`,
              reason: input.failed,
              retry: input.onRead(),
            }),
      )

  return h
    .div()
    .attr('data-provider-models', input.kind)
    .attr('data-provider-list', provider.list === null ? 'every' : 'set')
    .class(styles.row)
    .children(
      ...(input.editor === null
        ? [
            setLine(h, input, provider),
            followLine(h, input, provider, name),
            provider.note !== null && h.p.class(styles.note).attr('data-provider-note', input.kind).children(provider.note),
          ]
        : openList(h, input, provider, name)),
    )
}

/**
 * The row, and the few readings of an answer it is built from: one namespace, so a page that draws it imports one name
 * (`provider-models.ts` is the same shape on the server side).
 */
export class ProviderModelsRow {
  /** One provider's line and, behind Change, its checklist. */
  static readonly line = providerModelsRow
  /** The list as the line reads it: three ids, then how many more. */
  static readonly words = providerListWords
  /** Where the list bites beyond this app. */
  static readonly enforcement = enforcementWords
  /** The ids a checklist starts from when nobody set a list. */
  static readonly offered = offeredIds
  /** The checklist's models, every alias folded beside the model it names. */
  static readonly checklist = checklistModels
}

/** What a page hands the row: the answer, or the reason it could not be read, and where a press goes. */
export type ProviderRowInput<M> = ProviderModelsRowInput<M>
