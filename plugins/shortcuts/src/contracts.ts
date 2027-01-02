import { defineOperation } from '@notrecode/kernel/operation'
import { PageCommandId, RecordedStroke } from '@notrecode/runtime-contracts/shortcuts'
import { Schema } from 'effect'

/** Where a binding counts: only Anywhere in S1a; narrower scopes arrive with S7. */
const AnywhereScope = Schema.TaggedStruct('Anywhere', {})

/** A step that runs one page command with no input; Operation steps and inputs arrive with S6. */
const CommandStep = Schema.TaggedStruct('Command', { command: PageCommandId })

/** One stored shortcut: a stable id, exactly one recorded stroke, one Command step and the Anywhere scope. */
export const KeyBinding = Schema.Struct({
  id: Schema.NonEmptyString.annotate({ description: 'Stable across edits, so undo and replacement name one row.' }),
  keys: Schema.NonEmptyArray(RecordedStroke).check(Schema.isMaxLength(1)).annotate({ description: 'One recorded key stroke.' }),
  steps: Schema.NonEmptyArray(CommandStep)
    .check(Schema.isMaxLength(1))
    .annotate({ description: 'Exactly one Command step; a page command id and no input field.' }),
  scope: AnywhereScope,
})
export type KeyBinding = typeof KeyBinding.Type

/**
 * The shortcuts, in their order; later entries win. One list, kept in the installation or its active profile and the
 * same for everyone who uses it; in an installation with an organization, an owner or admin of it sets them.
 */
export const KeyBindingList = Schema.Array(KeyBinding).check(Schema.isMaxLength(200))
export type KeyBindingList = typeof KeyBindingList.Type

/** The layer a binding came from: the person's own profile or the installation. */
export const ShortcutLayer = Schema.Literals(['installation', 'profile'])
export type ShortcutLayer = typeof ShortcutLayer.Type

export class ShortcutRefused extends Schema.TaggedError<ShortcutRefused>()('ShortcutRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class ShortcutFailed extends Schema.TaggedError<ShortcutFailed>()('ShortcutFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const Errors = Schema.Union([ShortcutRefused, ShortcutFailed])

const ShortcutListEntry = Schema.Struct({
  ...KeyBinding.fields,
  layer: ShortcutLayer.annotate({ description: 'The layer the binding came from.' }),
})

const ShortcutsList = Schema.Struct({
  bindings: Schema.Array(ShortcutListEntry),
  hasProfile: Schema.Boolean.annotate({ description: 'Whether the caller has a profile of their own to keep the list in.' }),
})

export const ShortcutRefusal = Schema.Struct({ message: Schema.String, hint: Schema.String })
export type ShortcutRefusal = typeof ShortcutRefusal.Type

const ShortcutsCheck = Schema.Struct({
  keys: Schema.Array(RecordedStroke),
  holders: Schema.Array(KeyBinding),
  refusal: Schema.NullOr(ShortcutRefusal),
})

const ShortcutsSaved = Schema.Struct({
  binding: KeyBinding,
  bindings: KeyBindingList,
  layer: ShortcutLayer,
  generation: Schema.NullOr(Schema.Number),
})

const ShortcutsRemoved = Schema.Struct({
  id: Schema.String,
  removed: Schema.Boolean,
  bindings: KeyBindingList,
  layer: ShortcutLayer,
  generation: Schema.NullOr(Schema.Number),
})

export const shortcutsList = defineOperation({
  id: 'shortcuts.list',
  kind: 'query',
  description:
    "The list every person of this installation shares: each binding with the layer it came from, and whether the caller keeps one in a profile of their own. Read-only; the page's defaults join it in S1b.",
  input: Schema.Struct({}),
  output: ShortcutsList,
  error: Errors,
})

export const shortcutsCheck = defineOperation({
  id: 'shortcuts.check',
  kind: 'query',
  description: 'Who already holds these key strokes, ignoring one binding id, and whether the page refuses the stroke to a person. Read-only.',
  input: Schema.Struct({
    keys: Schema.NonEmptyArray(RecordedStroke).check(Schema.isMaxLength(1)),
    exceptId: Schema.optionalKey(Schema.String),
  }),
  output: ShortcutsCheck,
  error: Errors,
})

export const shortcutsSet = defineOperation({
  id: 'shortcuts.set',
  kind: 'mutation',
  personOnly: {
    step: 'set a shortcut themselves in Settings › Keyboard shortcuts',
    undo: 'set that shortcut back in Settings › Keyboard shortcuts',
  },
  description:
    'Save one shortcut for the caller, replacing the binding with the same id, through config.set with an expected value so a concurrent change is retried and the person guard, history and undo apply. Only a person sets shortcuts. Run only when the user asked.',
  input: Schema.Struct({ binding: KeyBinding }),
  output: ShortcutsSaved,
  error: Errors,
})

export const shortcutsRemove = defineOperation({
  id: 'shortcuts.remove',
  kind: 'mutation',
  personOnly: {
    step: 'remove a shortcut themselves in Settings › Keyboard shortcuts',
    undo: 'set that shortcut back in Settings › Keyboard shortcuts',
  },
  description:
    'Remove one shortcut of the caller by id, always writing the remaining list (an empty list included) through config.set with an expected value, so the person guard, history and undo apply and an older layer never comes back. Only a person removes shortcuts. Run only when the user asked.',
  input: Schema.Struct({ id: Schema.NonEmptyString }),
  output: ShortcutsRemoved,
  error: Errors,
})

export const operations = [shortcutsList, shortcutsCheck, shortcutsSet, shortcutsRemove]
