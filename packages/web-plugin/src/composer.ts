import { Mount } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { Schema, Stream } from 'effect'
import { buttonClasses } from './button-classes.ts'
import type { KernelClient } from './client.ts'
import { classes } from './design.ts'
import { iconMasks } from './icons.ts'

/**
 * The thread composer, lent to a plugin's island (owner round 28, items 12 and 13; DSH lends its `ComposerTools` to
 * dshfiles' backlog the same way): the same field, with its references drawn as chips, and the same `@` and `/` list
 * (threads, files, skills, projects, backlog items, commands), so a plugin's comment box or capture box is never a bare
 * textarea. The page owns both: it lends them when it mounts its first plugin island (`apps/web` `plugin-island.ts`),
 * and their code loads with the first field drawn, never with the page.
 *
 * A plugin draws, inside one wrapper: `Completion` on an empty element, then a `form` holding `Editor`. The list hangs
 * off the form (it floats above it, as wide as it), and a pick reaches the field as the `draft-input` event typing sends.
 * With nothing lent (a host that is not the page), the field is drawn and never completes: degraded, not broken.
 */

/** The field's element name. */
export const composerEditorTag = 'notre-composer-editor'

/** The event every edit of the field sends, its `detail` the draft: `{ value }`. */
export const composerDrafted = 'draft-input'

/** Sent drafts the field gave up (a send went through): the names a draft asked about are forgotten, as a new draft starts. */
export const composerSent = 'draft-sent'

/**
 * What a field binder (an item of the `thread.composer.binder` slot, such as the drafts plugin's shared draft) tells the
 * thread composer, each sent on the field: a remote edit's text is `composerDrafted`; the shared draft and the revision
 * the field shows, which a send claims, is this one (`{ draftId, seq }`, `draftId: ''` once the field is local again).
 */
export const composerSharedRevision = 'draft-shared-revision'

/** Another person's edit reached the field's shared draft: `{ participant, at }` (a steer right after it asks first). */
export const composerRemoteEdit = 'draft-remote-edit'

/** What the page lends: the completion for one host element, and the `+` that opens a host's list of everything. */
export interface ComposerLoan {
  readonly complete: (host: Element) => Stream.Stream<never, never, KernelClient>
  readonly browse: (menuId: string) => void
}

let loan: ComposerLoan | null = null

/** The field: its draft is a plain property, as a textarea's `value`; references are written as their tokens. */
const Editor = Html.customElement({
  tag: composerEditorTag,
  properties: { value: Schema.String },
  events: { [composerDrafted]: Schema.Struct({ value: Schema.String }) },
})

/**
 * The `@` and `/` completion of the form next to its host. The host names its list (`data-menu-id`, unique on the page)
 * and the thread its rows are relative to (`data-thread`, `''` outside a thread: commands that need one are left out).
 */
const Completion = Mount.makeStream('PluginComposerCompletion', { args: { editor: Schema.optionalKey(Schema.String) } }, (element: Element) =>
  loan === null ? Stream.never : loan.complete(element),
)

/**
 * The field's own look, shared by the page's composer and every lent one: the placeholder of an empty draft, drawn where
 * its first line would be, and the text that wraps instead of scrolling sideways.
 */
const field = css.class({
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  outline: 'none',
  cursor: 'text',
  '&[data-empty="true"]::before': {
    content: 'attr(placeholder)',
    position: 'absolute',
    color: 'fg-subtle',
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    maxWidth: 'calc(100% - 32px)',
  },
})

/**
 * The composer's card, shared by the thread composer, the question form's own-answer box: one raised box with the
 * attachments above the field, the field borderless inside it, and the bar under it. A host adds its own states on top
 * (the thread card's quiet and tinted ones); it never draws a second card.
 */
const card = css.class({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border-strong',
  borderRadius: 'xl',
  backgroundColor: 'bg-raised',
  boxShadow: 'raised',
  _focusWithin: { borderColor: 'fg-subtle', outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
})

/** What a box's `+` sends, what it is called and what its host adds on top of the kit's own class. */
interface AttachOptions<M> {
  /** The message a press sends: the host's `Pick` file action, or whatever else its own list of files holds. */
  readonly onPress: M
  /** The accessible name and the tip under the pointer: "Attach files" unless a box takes something narrower. */
  readonly label?: string | undefined
  readonly disabled?: boolean | undefined
  /** A class on top of the kit's `+`, for the host's seat in its own row (a bar that pushes it to the left end). */
  readonly class?: string | undefined
}

export const PluginComposer = {
  Editor,
  Completion,
  field,
  card,
  /**
   * The round `+` that attaches files, one for every box that takes them (the thread composer's own, the question form's
   * own-answer box, the annotations layer's card, the mockup's comment row). A press sends what `onPress` names, and the
   * box's files handler answers it with the browser's chooser (`HtmlFiles.pick`, one for all of them: `multiple`, so a
   * person picks a batch as they paste one), the same way a dropped or pasted file arrives. Its 32 px round seat grows to
   * the 44 px tap target wherever a finger presses. The glyph hides from a screen reader: the button carries the words.
   */
  attach: <M>(h: Html.H<M>, options: AttachOptions<M>) =>
    h.button
      .attr('type', 'button')
      .attr('aria-label', options.label ?? 'Attach files')
      .attr('data-tip', options.label ?? 'Attach files')
      .attr('disabled', options.disabled === true ? '' : undefined)
      .class(classes(buttonClasses.composerPlus, options.class ?? false))
      .on('click', () => options.onPress)
      .children(h.span.class(iconMasks.plus).attr('aria-hidden', 'true')),
  /** The page lends its composer; a second loan replaces the first (a hot reload of the shell). */
  lend: (next: ComposerLoan): void => {
    loan = next
  },
  /** The `+` beside a lent composer: its host's list opens on every command and skill. Nothing happens with no loan. */
  browse: (menuId: string): void => loan?.browse(menuId),
} as const
