import { AnswerFiles } from '@notrecode/threads/contracts/answer-files'
import { Draft, DraftFiles, FileEvent, type FileAction, fileDrop, fileInput, filesView, UploadAnswer } from '@notrecode/threads/web/answer-files'
import { composerDrafted, PluginComposer } from '@notrecode/web-plugin/composer'
import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { classes, inlineError } from '@notrecode/web-plugin/design'
import { Intent, KernelClient } from '@notrecode/web-plugin/client'
import { compactAge } from '@notrecode/web-plugin/compact-age'
import { changeSignals } from '@notrecode/web-plugin/change-signals'
import { DraftAnnotations } from '@notrecode/web-plugin/draft-annotations'
import { describeError } from '@notrecode/web-plugin/errors'
import { watchOf } from '@notrecode/web-plugin/followed-watch'
import { HoverIntent, hoverIntent, LeftAt } from '@notrecode/web-plugin/hover-intent'
import { pageSettings } from '@notrecode/web-plugin/page-settings'
import { Effect, Match, Schema, Stream } from 'effect'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { annotationsSent, annotationsWatch, SentAnnotation } from '../contracts.ts'
import { annotationList, commentField, FocusField } from './annotation-list.ts'
import { annotationIcons } from './icons.ts'
import { LocalDrafts, ShownAnnotation, ShownEvent } from './local-drafts.ts'
import { Pins } from './pins.ts'
import { Box, layerUi, Passage, Pin, Reveal, Surface, SurfaceReport } from './surface.ts'

/**
 * The annotations layer over a thread's timeline (`thread.body`, after the timeline), DSH's Annotate, done the way
 * Notion and Linear mark comments:
 *
 * 1. Select text in any message: a small Annotate button rises above the selection (on a phone once the native
 *    selection settles, 44 px). It opens the comment box: "Add a comment, Enter to save", Cancel / Annotate.
 * 2. Each draft is underlined in the text; a small numbered pin sits in the margin at the passage's first line. Hovering
 *    or pressing a pin (or, on a phone, the underlined text) shows its one popover: never a stack of them. Drafts whose
 *    passages start on one line share a pin that says which ("1–2"), and its popover lists them, as Notion and Google
 *    Docs do with several comments on one line; on a phone such a line has that pin too.
 *    A draft is drawn from the press, before the server has it: grey and dashed until it is saved. One that could not
 *    be saved loses its underline and its pin reads "!", with why and Retry in its popover. Edit and Delete work in
 *    every state.
 * 3. `annotations.reveal` (a quote pressed in the composer's list) scrolls to the passage and washes it for a moment.
 */

export const LayerMessage = UiSchema.TaggedEnum({
  /** The watch of the island's thread answered: the thread it is for rides along, so a write names it. */
  Watched: { threadId: Schema.String, event: ShownEvent },
  /** The island names its thread before the watch answers: a slow or refused watch still leaves a write its thread. */
  Bound: { threadId: Schema.String },
  /** The server refused this person the drafts: a read that only failed is asked again and says nothing here. */
  Refused: {},
  Reported: { report: SurfaceReport },
  Annotated: {},
  Files: FileEvent,
  Typed: { value: Schema.String },
  Saved: {},
  Cancelled: {},
  Hovered: { id: Schema.String },
  Left: { id: Schema.String, at: LeftAt },
  /** The hover intent's own two answers: the pin the mouse gave up for, and a popover nothing points at any more. */
  Rested: { id: Schema.String },
  ClosedHover: {},
  PressedPin: { id: Schema.String },
  Dismissed: {},
  Edited: { id: Schema.String },
  EditTyped: { value: Schema.String },
  EditSaved: {},
  EditCancelled: {},
  Removed: { id: Schema.String },
  Retried: { id: Schema.String },
  Answered: {},
  Failed: { message: Schema.String },
  /** The thread's `annotations.showSent` setting and the caller's sent annotations were read. */
  SentLoaded: { showSent: Schema.Boolean, items: Schema.Array(SentAnnotation) },
  /** The caller's sent annotations were read again, for the answer of the one just opened. */
  SentRead: { items: Schema.Array(SentAnnotation) },
  /** A sent annotation was opened from its focusable mark (keyboard or press). */
  OpenedSent: { messageId: Schema.String, index: Schema.Int },
  /** The sent sheet's "Show the answer" button. */
  ShowAnswer: { messageId: Schema.String },
  /** The sent sheet's "Annotate again" button: a new draft on the same passage. */
  AnnotateAgain: { text: Schema.String, messageId: Schema.String },
})
type LayerMessage = typeof LayerMessage.Type

const Write = Schema.Union([
  Schema.TaggedStruct('Add', { attachments: AnswerFiles, text: Schema.String, comment: Schema.String, messageId: Schema.String }),
  Schema.TaggedStruct('Retry', { id: Schema.String }),
  Schema.TaggedStruct('Update', { id: Schema.String, comment: Schema.String }),
  Schema.TaggedStruct('Remove', { id: Schema.String }),
])

/**
 * A draft write. An add shows its draft at once and drops the browser's selection it came from, so the next passage can
 * be selected while it saves; how it went is the draft's own state (`local-drafts.ts`), never this command's answer.
 */
export class WriteDraft extends Command.Service<WriteDraft>()('annotations/WriteDraft', {
  args: { threadId: Schema.String, write: Write },
  success: LayerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId, write }) =>
        Match.valueTags(write, {
          Add: write =>
            Effect.suspend(() => {
              // This runs a moment after the comment box closed: a passage the person began to select since then stays.
              const selection = window.getSelection()
              if (selection?.toString().trim() === write.text) selection.removeAllRanges()
              return LocalDrafts.save(client, {
                key: Intent.fresh(),
                threadId,
                ...(write.attachments ? { attachments: write.attachments } : {}),
                text: write.text,
                comment: write.comment,
                messageId: write.messageId,
              })
            }),
          Retry: write => LocalDrafts.retry(client, write.id),
          Update: write => LocalDrafts.edit(client, threadId, write.id, write.comment),
          Remove: write => LocalDrafts.remove(client, threadId, write.id),
        }).pipe(
          Effect.match({
            onSuccess: () => LayerMessage.Answered(),
            onFailure: error => LayerMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Reads the sent annotations again when one without an answer is opened: the answer may have come since. */
export class ReadSent extends Command.Service<ReadSent>()('annotations/ReadSent', {
  args: { threadId: Schema.String },
  success: LayerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId }) =>
        client.invoke(annotationsSent, { threadId }).pipe(
          Effect.match({
            onSuccess: ({ items }) => LayerMessage.SentRead({ items }),
            onFailure: error => LayerMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const watched = Stream.unwrap(
  Effect.gen(function* () {
    const client = yield* KernelClient
    const threadId = (yield* IslandParams)['threadId'] ?? ''

    if (threadId === '') return Stream.empty
    return Stream.concat(
      Stream.make(LayerMessage.Bound({ threadId })),
      LocalDrafts.follow(client, threadId).pipe(
        Stream.filter(feed => feed._tag === 'Event' || feed.refused),
        Stream.map(feed => (feed._tag === 'Event' ? LayerMessage.Watched({ threadId, event: feed.event }) : LayerMessage.Refused())),
      ),
    )
  }),
)

/** The thread setting that shows the caller's sent annotations in the timeline. */
const showSentKey = 'annotations.showSent'

/** The caller's sent annotations, each flattened to the mark its quote draws and the sending item it belongs to. */
const sentEntries = (items: ReadonlyArray<SentAnnotation>) => {
  let index = 0
  return items.flatMap(item =>
    item.quotes.flatMap(quote => {
      index += 1
      return quote.text.trim() === '' ? [] : [{ mark: { messageId: quote.messageId, index, text: quote.text }, item, quote }]
    }),
  )
}

/** Reads `annotations.showSent` for this thread (off by default), then `annotations.sent` when on, and again when the setting or the drafts change (a sent draft leaves them). */
const sentFeed = Stream.unwrap(
  Effect.gen(function* () {
    const threadId = (yield* IslandParams)['threadId'] ?? ''
    if (threadId === '') return Stream.empty
    const client = yield* KernelClient
    const read = Effect.gen(function* () {
      const value = yield* pageSettings
        .of()
        .thread({ thread: threadId, key: showSentKey })
        .pipe(
          Effect.provideService(KernelClient, client),
          Effect.orElseSucceed(() => undefined),
        )
      if (value !== true) return LayerMessage.SentLoaded({ showSent: false, items: [] })
      const loaded = yield* client.invoke(annotationsSent, { threadId }).pipe(
        Effect.map(answer => LayerMessage.SentLoaded({ showSent: true, items: answer.items })),
        Effect.catch(error =>
          Effect.as(Effect.logWarning('the sent annotations could not be read', error), LayerMessage.SentLoaded({ showSent: false, items: [] })),
        ),
      )

      return loaded
    })
    const changes = changeSignals({
      watch: [watchOf(annotationsWatch, { input: { threadId }, about: event => event._tag === 'Drafts', late: true })],
      settings: key => key === showSentKey,
      reloads: true,
    })

    return Stream.concat(Stream.fromEffect(read), changes.pipe(Stream.mapEffect(() => read)))
  }),
)

/** The drafts the one popover shows, where it opens from, whether a press keeps it open past the pointer, and the comment being edited. */
const Active = Schema.Struct({
  ids: Schema.Array(Schema.String),
  anchor: Box,
  pinned: Schema.Boolean,
  editing: Schema.NullOr(Schema.Struct({ id: Schema.String, value: Schema.String })),
})

const LayerModel = Schema.Struct({
  threadId: Schema.String,
  annotations: Schema.Array(ShownAnnotation),
  /** The passage selected now, while the Annotate button or the comment box is up. */
  selection: Schema.NullOr(Passage),
  composing: Schema.Boolean,
  /** Annotate was pressed while the box's files were still uploading: it saves once they are stored, as the composer holds a send. */
  held: Schema.Boolean,
  drafts: Schema.Record(Schema.String, Draft),
  pins: Schema.Array(Pin),
  active: Schema.NullOr(Active),
  /** The pin the mouse is on, and the one whose popover it opened, by their first draft's id. */
  hover: HoverIntent,
  reveal: Schema.NullOr(Reveal),
  error: Schema.String,
  /** The drafts watch was refused: this person may not annotate here (a viewer, a guest), so no Annotate. */
  closed: Schema.Boolean,
  /** Whether this thread shows the caller's already-sent annotations (`annotations.showSent`). */
  showSent: Schema.Boolean,
  /** The caller's sent annotations, as `annotations.sent` answered them. */
  sent: Schema.Array(SentAnnotation),
  /** The sent annotation whose sheet is open. */
  sentOpen: Schema.NullOr(Schema.Struct({ messageId: Schema.String, index: Schema.Int })),
})
type LayerModel = typeof LayerModel.Type

/** The sent annotation a mark stands for, or undefined when the thread does not show them or it left the list. */
const sentEntry = (model: LayerModel, mark: { readonly messageId: string; readonly index: number }) =>
  model.showSent ? sentEntries(model.sent).find(entry => entry.mark.messageId === mark.messageId && entry.mark.index === mark.index) : undefined

const px = (value: number) => `${String(Math.round(value))}px`

const styles = {
  host: css.class({ display: 'contents' }),
  // DSH's Annotate: the inverse fill, the one action a selection offers.
  annotate: css.class({
    position: 'fixed',
    zIndex: '30',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    height: '32px',
    paddingInline: 1.25,
    translate: '-50% 0',
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    boxShadow: 'popover',
    font: 'inherit',
    fontSize: 'sm',
    fontWeight: 'medium',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    animation: 'enter 120ms cubic-bezier(0.23, 1, 0.32, 1)',
  }),
  annotateTouch: css.class({ height: 'tap', paddingInline: 2 }),
  card: css.class({
    position: 'fixed',
    zIndex: '30',
    boxSizing: 'border-box',
    width: 'min(360px, calc(100vw - 16px))',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    animation: 'enter 160ms cubic-bezier(0.23, 1, 0.32, 1)',
  }),
  composer: css.class({ position: 'relative', minWidth: 0 }),
  editor: css.class({ display: 'block', maxHeight: '30vh', overflowY: 'auto' }),
  attach: css.class({ marginRight: 'auto' }),
  actions: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 1 }),
  // A small numbered pin in the margin, in the accent of the mark it stands for.
  pin: css.class({
    position: 'fixed',
    zIndex: '25',
    display: 'grid',
    placeItems: 'center',
    boxSizing: 'border-box',
    minWidth: '20px',
    height: '20px',
    paddingInline: 0.5,
    whiteSpace: 'nowrap',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'full',
    backgroundColor: 'bg-raised',
    color: 'accent-ink',
    fontFamily: 'mono',
    fontSize: '2xs',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    _hover: { backgroundColor: 'accent-subtle' },
    '&[aria-expanded="true"]': { backgroundColor: 'accent', color: 'bg', borderColor: 'accent' },
    // On its way to the server: none of the accent a saved one has.
    '&[data-state="saving"]': { borderStyle: 'dashed', borderColor: 'fg-subtle', backgroundColor: 'bg', color: 'fg-muted' },
    '&[data-state="saving"][aria-expanded="true"]': { backgroundColor: 'bg-hover', color: 'fg', borderColor: 'fg-subtle' },
    // Not on the server: the mark it stood for is gone, and the pin says why it is still here.
    '&[data-state="failed"]': { borderColor: 'danger', color: 'danger-ink' },
    '&[data-state="failed"][aria-expanded="true"]': { backgroundColor: 'danger', color: 'bg', borderColor: 'danger' },
    // A finger's 44 px around the pin's own 20.
    touch: { '&::after': { content: '""', position: 'absolute', inset: '-13px' } },
  }),
  popover: css.class({
    position: 'fixed',
    zIndex: '30',
    boxSizing: 'border-box',
    width: 'min(320px, calc(100vw - 16px))',
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    overflowY: 'auto',
  }),
  // The sent marks' focusable buttons: reached by Tab and read out, drawn only while the keyboard is on one.
  sentMarks: css.class({
    position: 'absolute',
    width: '1px',
    height: '1px',
    padding: 0,
    margin: 0,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
    border: 0,
    _focusVisible: {
      position: 'fixed',
      zIndex: '30',
      top: '16px',
      right: '16px',
      width: 'auto',
      height: 'auto',
      maxWidth: 'min(320px, calc(100vw - 32px))',
      paddingInline: 1.5,
      paddingBlock: 1,
      clipPath: 'none',
      textOverflow: 'ellipsis',
      backgroundColor: 'bg-raised',
      color: 'fg',
      borderRadius: 'sm',
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: 'focus',
    },
  }),
  sentQuote: css.class({
    margin: 0,
    paddingInline: 1,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'accent',
    color: 'fg-muted',
    whiteSpace: 'pre-wrap',
  }),
  sentMeta: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
}

/** Above the passage when there is room under the pane's top, else under its last line. */
const annotatePlace = (passage: typeof Passage.Type) => {
  const height = passage.touch ? 44 : 32
  // A touch selection's handles hang under its last line: the button clears them.
  const below = passage.touch ? passage.end.bottom + 32 : passage.rect.bottom + 8
  const top = passage.rect.top - height - 8 >= 8 ? passage.rect.top - height - 8 : below
  const centre = passage.touch ? passage.end.right : (passage.rect.left + passage.rect.right) / 2
  // A selection taller than the window ends under it: the button stays inside.
  return { left: `clamp(64px, ${px(centre)}, calc(100vw - 64px))`, top: `min(${px(top)}, calc(100vh - ${px(height + 8)}))` }
}

/** The comment box opens where the button was: above the passage, or under it near the pane's top. */
const cardPlace = (passage: typeof Passage.Type) => {
  const centre = (passage.rect.left + passage.rect.right) / 2
  const left = `clamp(8px, calc(${px(centre)} - min(180px, 50vw - 8px)), calc(100vw - min(360px, 100vw - 16px) - 8px))`
  return passage.rect.top > 180
    ? { left, bottom: `calc(100vh - ${px(passage.rect.top - 8)})` }
    : { left, top: `min(${px(passage.rect.bottom + 8)}, calc(100vh - 220px))` }
}

/** The draft's popover, under the line it opens from, kept inside the window. */
const popoverPlace = (anchor: typeof Box.Type) => ({
  left: `clamp(8px, ${px(anchor.right - 320)}, calc(100vw - min(320px, 100vw - 16px) - 8px))`,
  top: px(anchor.bottom + 6),
  // Several drafts, or a very long comment, scroll inside the window.
  'max-height': `max(160px, calc(100vh - ${px(anchor.bottom + 14)}))`,
})

const anchorOf = (pin: Pin) => ({ left: pin.left, top: pin.top, right: pin.left + 20, bottom: pin.bottom })

const pinOf = (pins: ReadonlyArray<Pin>, id: string | undefined) =>
  id === undefined ? undefined : pins.find(pin => pin.ids.some(each => DraftAnnotations.same(each, id)))

const annotationOf = (annotations: ReadonlyArray<ShownAnnotation>, id: string) => annotations.find(each => DraftAnnotations.same(each.id, id))

/**
 * A pin's popover follows its pin while the timeline scrolls, and a pin scrolled away takes its popover with it. Without
 * a margin (a phone) the popover opened from the text stays where it opened.
 */
const followPin = (active: typeof Active.Type | null, placed: Extract<SurfaceReport, { readonly _tag: 'Placed' }>) => {
  if (active === null) return null
  if (!placed.margin) return active
  const pin = pinOf(placed.pins, active.ids[0])
  return pin === undefined ? null : { ...active, anchor: anchorOf(pin) }
}

/** The hover intent while the mouse holds the popover open; one a press keeps, or none, is not its to move or close. */
const hoverOf = (model: typeof LayerModel.Type): HoverIntent => (model.active === null || model.active.pinned ? hoverIntent.idle : model.hover)

const draftKey = (thread: string, passage: typeof Passage.Type) => JSON.stringify([thread, passage.messageId, passage.text])
const emptyDraft: Draft = { selected: [], custom: '' }

const LayerDef = Html.component({ name: 'AnnotationsLayer', model: LayerModel, message: LayerMessage, events: IslandEvents })

type LayerStep<R, L> = Component.Step<typeof LayerModel.Type, LayerMessage, typeof IslandEvents.Type, R, L>

/**
 * Saves the comment box's draft, the chat composer's way with files still on their way: the press is held and goes
 * when they are stored. A file that failed releases it; the box says so, with Retry.
 */
const saving = <R, L>($: LayerStep<R, L>, drafts: LayerModel['drafts']) => {
  const passage = $.model.selection
  if (!$.model.composing) return $.evolve({ drafts, held: false })
  if (passage === null) return $.evolve({ drafts, composing: false, held: false })
  const id = draftKey($.model.threadId, passage)
  const draft = drafts[id] ?? emptyDraft
  if (draft.arriving?.length) return $.evolve({ drafts, held: true })
  if (DraftFiles.heldBy(draft)) return $.evolve({ drafts, held: false })
  const rest = { ...drafts }
  delete rest[id]
  return $.evolve({ composing: false, held: false, drafts: rest, selection: null, error: '' }).run(
    WriteDraft.make({
      threadId: $.model.threadId,
      write: {
        _tag: 'Add',
        text: passage.text,
        comment: draft.custom.trim(),
        ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
        messageId: passage.messageId,
      },
    }),
  )
}

/** Shows the popover of the pin the hover intent has open. */
const opening = <R, L>($: LayerStep<R, L>, hover: HoverIntent) => {
  const pin = pinOf($.model.pins, hover.open)
  if (pin === undefined) return $.evolve({})
  if (pinOf([pin], $.model.active?.ids[0]) !== undefined) return $.evolve({ hover })
  return $.evolve({ hover, active: { ids: pin.ids, anchor: anchorOf(pin), pinned: false, editing: null } })
}

export const AnnotationsLayerNoDeps = LayerDef.make({
  init: $ =>
    $.set({
      threadId: '',
      annotations: [],
      selection: null,
      composing: false,
      held: false,
      drafts: {},
      pins: [],
      active: null,
      hover: hoverIntent.idle,
      reveal: null,
      error: '',
      closed: false,
      showSent: false,
      sent: [],
      sentOpen: null,
    }),
  subscriptions: ({ model }) => [
    Subscription.make('drafts', watched),
    Subscription.make('sent', sentFeed),
    ...hoverIntent.subscriptions({
      key: 'pin',
      state: hoverOf(model),
      card: '[data-annotations="mark-popover"]',
      rested: id => LayerMessage.Rested({ id }),
      closed: () => LayerMessage.ClosedHover(),
    }),
  ],
  update: {
    Watched: ($, { threadId, event }) => {
      if (event._tag === 'Reveal') return $.evolve({ threadId, reveal: { at: event.at, text: event.annotation.text, messageId: event.annotation.messageId } })
      const shown = $.model.active
      // A draft just saved comes back under the server's id: its open popover stays with it.
      const ids = shown === null ? [] : shown.ids.flatMap(id => annotationOf(event.annotations, id)?.id ?? [])
      const edited = shown === null || shown.editing === null ? undefined : annotationOf(event.annotations, shown.editing.id)
      const editing = shown === null || shown.editing === null || edited === undefined ? null : { ...shown.editing, id: edited.id }
      const active = shown === null || ids.length === 0 ? null : { ...shown, ids, editing }
      return $.evolve({ threadId, annotations: event.annotations, active, closed: false })
    },
    Bound: ($, { threadId }) => $.evolve({ threadId }),
    // A server without the plugin, or drafts this person may not keep (a viewer, a guest): the layer offers nothing rather
    // than an Annotate whose add would be refused.
    Refused: $ => $.evolve({ annotations: [], closed: true, selection: null, composing: false, held: false }),
    Reported: ($, { report }) => {
      return Match.valueTags(report, {
        Selected: report => {
          // The comment box holds its passage while the person types: a new selection does not move it.
          return $.model.composing ? $.evolve({}) : $.evolve({ selection: report.passage, active: null, error: '' })
        },
        Unselected: () => ($.model.composing ? $.evolve({}) : $.evolve({ selection: null })),
        Placed: report => $.evolve({ pins: report.pins, active: followPin($.model.active, report) }),
        PressedMark: report => $.evolve({ active: { ids: report.ids, anchor: report.line, pinned: true, editing: null }, selection: null }),
        PressedSent: ({ messageId, index }) => {
          const entry = sentEntry($.model, { messageId, index })
          if (entry === undefined) return $.evolve({})
          const next = $.evolve({ sentOpen: { messageId, index }, active: null, selection: null })
          return entry.item.reply === null ? next.run(ReadSent.make({ threadId: $.model.threadId })) : next
        },
        Dismissed: () => $.evolve({ active: null, sentOpen: null }),
      })
    },
    Annotated: $ =>
      $.model.selection === null || $.model.threadId === '' || $.model.closed ? $.evolve({}) : $.evolve({ composing: true, held: false, error: '' }),
    Files: ($, event) => {
      const current = $.model.drafts[event.id] ?? emptyDraft
      const { draft, command } = DraftFiles.change(current, event, LayerMessage.Files)
      const drafts = { ...$.model.drafts, [event.id]: draft }
      if (command !== undefined) return $.evolve({ drafts }).run(command)
      // A held Annotate goes once the last file is stored; a file that failed lets it go, and the box says why.
      return $.model.held && $.model.selection !== null && event.id === draftKey($.model.threadId, $.model.selection) ? saving($, drafts) : $.evolve({ drafts })
    },
    Typed: ($, { value }) => {
      if (!$.model.selection) return $
      const id = draftKey($.model.threadId, $.model.selection)
      return $.evolve({ drafts: { ...$.model.drafts, [id]: { ...($.model.drafts[id] ?? emptyDraft), custom: value } } })
    },
    Saved: $ => saving($, $.model.drafts),
    Cancelled: $ => $.evolve({ composing: false, held: false, selection: null }),
    Hovered: ($, { id }) => {
      if ($.model.active?.pinned === true) return $.evolve({})
      const hover = hoverOf($.model)
      return opening($, hover.open === '' ? hoverIntent.focused(id) : hoverIntent.pointed(hover, id))
    },
    Left: ($, { id, at }) => $.evolve({ hover: hoverIntent.left(hoverOf($.model), id, at) }),
    Rested: ($, { id }) => opening($, hoverIntent.rested(hoverOf($.model), id)),
    ClosedHover: $ => $.evolve({ hover: hoverIntent.closed(), ...($.model.active?.pinned === true ? {} : { active: null }) }),
    PressedPin: ($, { id }) => {
      const pin = pinOf($.model.pins, id)
      if (pin === undefined) return $.evolve({})
      if ($.model.active?.pinned === true && pinOf([pin], $.model.active.ids[0]) !== undefined) return $.evolve({ active: null })
      return $.evolve({ active: { ids: pin.ids, anchor: anchorOf(pin), pinned: true, editing: null } })
    },
    Dismissed: $ => $.evolve({ active: null, sentOpen: null }),
    Edited: ($, { id }) => {
      const active = $.model.active
      const annotation = annotationOf($.model.annotations, id)
      return active === null || annotation === undefined
        ? $.evolve({})
        : $.evolve({ active: { ...active, pinned: true, editing: { id: annotation.id, value: annotation.comment } } })
    },
    EditTyped: ($, { value }) => {
      const active = $.model.active
      return active === null || active.editing === null ? $.evolve({}) : $.evolve({ active: { ...active, editing: { ...active.editing, value } } })
    },
    EditSaved: $ => {
      const active = $.model.active
      if (active === null || active.editing === null) return $.evolve({})
      return $.evolve({ active: { ...active, editing: null } }).run(
        WriteDraft.make({ threadId: $.model.threadId, write: { _tag: 'Update', id: active.editing.id, comment: active.editing.value.trim() } }),
      )
    },
    EditCancelled: $ => ($.model.active === null ? $.evolve({}) : $.evolve({ active: { ...$.model.active, editing: null } })),
    // The popover stays with the other drafts of its line, and closes with the last one.
    Removed: ($, { id }) => {
      const active = $.model.active
      const ids = active === null ? [] : active.ids.filter(each => !DraftAnnotations.same(each, id))
      const editing = active === null || active.editing === null || DraftAnnotations.same(active.editing.id, id) ? null : active.editing
      return $.evolve({ active: active === null || ids.length === 0 ? null : { ...active, ids, editing, pinned: true } }).run(
        WriteDraft.make({ threadId: $.model.threadId, write: { _tag: 'Remove', id } }),
      )
    },
    Retried: ($, { id }) =>
      $.evolve({ active: $.model.active !== null && $.model.active.ids.length > 1 ? $.model.active : null }).run(
        WriteDraft.make({ threadId: $.model.threadId, write: { _tag: 'Retry', id } }),
      ),
    Answered: $ => $.evolve({ error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    SentLoaded: ($, { showSent, items }) => $.evolve({ showSent, sent: showSent ? items : [], sentOpen: showSent ? $.model.sentOpen : null }),
    OpenedSent: ($, { messageId, index }) => {
      const entry = sentEntry($.model, { messageId, index })
      if (entry === undefined) return $.evolve({})
      const next = $.evolve({ sentOpen: { messageId, index }, active: null, selection: null })
      return entry.item.reply === null ? next.run(ReadSent.make({ threadId: $.model.threadId })) : next
    },
    SentRead: ($, { items }) => ($.model.showSent ? $.evolve({ sent: items }) : $.evolve({})),
    ShowAnswer: ($, { messageId }) => $.evolve({ sentOpen: null }).emit(IslandEvents.RunCommand({ command: 'timeline.message.reveal', input: { messageId } })),
    AnnotateAgain: ($, { text, messageId }) =>
      $.model.threadId === ''
        ? $.evolve({ sentOpen: null })
        : $.evolve({ sentOpen: null }).run(WriteDraft.make({ threadId: $.model.threadId, write: { _tag: 'Add', text, comment: '', messageId } })),
  },
  view: (h, model) => {
    const annotate = () => {
      const passage = model.selection
      if (passage === null || model.closed || model.composing || model.threadId === '') return null
      const place = annotatePlace(passage)
      return h.button
        .key('annotate')
        .attr('type', 'button')
        .attr(layerUi, 'annotate')
        .attr('data-annotations', 'annotate')
        .class(passage.touch ? `${styles.annotate} ${styles.annotateTouch}` : styles.annotate)
        .style({ left: place.left, top: place.top })
        .on('click', LayerMessage.Annotated())
        .children(h.span.class(annotationIcons.annotate).attr('aria-hidden', 'true'), 'Annotate')
    }

    const card = () => {
      const passage = model.selection
      if (passage === null || !model.composing) return null
      const id = draftKey(model.threadId, passage)
      const draft = model.drafts[id] ?? emptyDraft
      const scope = `annotation-${model.threadId}`
      const file = (action: FileAction) => LayerMessage.Files({ id, threadId: model.threadId, action })
      return h.div
        .key('card')
        .onMount(fileInput({ id: scope }).pipe(Mount.map(files => file({ _tag: 'Add', files }))))
        .dropTarget(fileDrop)
        .on('drop', ({ files }) => file({ _tag: 'Add', files }))
        .attr(layerUi, 'card')
        .attr('data-annotations', 'comment')
        .attr('role', 'dialog')
        .attr('aria-label', 'Annotate the selected text')
        .class(styles.card)
        .style(cardPlace(passage))
        .children(
          // The composer's attachment row: its tray above the words, drawn only once a file comes.
          (!!draft.previews?.length || !!draft.arriving?.length || !!draft.failed?.length || !!draft.notice) &&
            filesView(h, draft, file, buttonClasses.secondarySm, false, scope, 'tray').key('files'),
          // Keyed: the tray coming above it keeps the field, its words and its focus.
          h.div
            .key('field')
            .class(styles.composer)
            .children(
              h.div
                .attr('data-thread', model.threadId)
                .attr('data-menu-id', scope)
                .onMount(PluginComposer.Completion({}).pipe(Mount.map(() => Component.noop))),
              h.form.on('submit', LayerMessage.Saved(), { preventDefault: true }).children(
                PluginComposer.Editor(h)
                  .class(classes(commentField, PluginComposer.field, styles.editor))
                  .attr('role', 'textbox')
                  .attr('aria-multiline', 'true')
                  .attr('aria-label', 'Comment')
                  .attr('aria-busy', draft.arriving?.length ? 'true' : 'false')
                  .attr('placeholder', draft.arriving?.length ? 'Preparing your files…' : 'Add a comment, Enter to save')
                  .attr('data-annotations', 'comment-field')
                  .value(draft.custom)
                  .onMount(FocusField({}))
                  .on(composerDrafted, ({ value }) => LayerMessage.Typed({ value }))
                  .on(
                    'keydown',
                    ({ key, shift, composing }) => {
                      if (composing) return undefined
                      if (key === 'Enter' && !shift) return LayerMessage.Saved()
                      if (key === 'Escape') return LayerMessage.Cancelled()
                      return undefined
                    },
                    { preventDefault: true },
                  ),
              ),
            ),
          model.error !== '' && h.p.attr('role', 'alert').class(inlineError).children(model.error),
          h.div.class(styles.actions).children(
            PluginComposer.attach(h, { onPress: file({ _tag: 'Pick' }), class: styles.attach }),
            h.button.attr('type', 'button').class(buttonClasses.secondarySm).on('click', LayerMessage.Cancelled()).children('Cancel'),
            h.button
              .attr('type', 'button')
              .class(buttonClasses.primarySm)
              .attr('data-annotations', 'save')
              // As the composer's Send: never greyed while files upload; a press waits for them (`held`).
              .attr('aria-busy', model.held ? 'true' : undefined)
              .on('click', LayerMessage.Saved())
              .children('Annotate'),
          ),
        )
    }

    const popover = () => {
      const active = model.active
      const shown = active === null ? [] : active.ids.flatMap(id => annotationOf(model.annotations, id) ?? [])
      const [first] = shown
      if (active === null || first === undefined) return null
      return h.div
        .key(`popover:${DraftAnnotations.keyOf(first.id)}`)
        .attr(layerUi, 'popover')
        .attr('data-annotations', 'mark-popover')
        .attr('role', 'dialog')
        .attr('aria-label', Pins.named(shown.map(each => each.index)))
        .class(styles.popover)
        .style(popoverPlace(active.anchor))
        .on('mouseenter', LayerMessage.Hovered({ id: first.id }))
        .on('mouseleave', payload => LayerMessage.Left({ id: first.id, at: hoverIntent.at(payload) }))
        .children(
          annotationList(h, {
            annotations: shown,
            editing: active.editing,
            on: {
              edited: id => LayerMessage.Edited({ id }),
              typed: value => LayerMessage.EditTyped({ value }),
              saved: () => LayerMessage.EditSaved(),
              cancelled: () => LayerMessage.EditCancelled(),
              removed: id => LayerMessage.Removed({ id }),
              retried: id => LayerMessage.Retried({ id }),
            },
          }),
        )
    }

    const pins = model.pins.map(pin => {
      const held = pin.ids.flatMap(id => annotationOf(model.annotations, id) ?? [])
      const [first] = held
      if (first === undefined) return null
      const numbers = held.map(each => each.index)
      const state = Pins.stateOf(held)
      const label = Pins.label(numbers)
      return (
        h.button
          .key(DraftAnnotations.keyOf(first.id))
          .attr('type', 'button')
          .attr(layerUi, 'pin')
          .attr('data-annotation-pin', label)
          .attr('aria-label', `${Pins.named(numbers)}${state === 'failed' ? ', not saved' : state === 'saving' ? ', not saved yet' : ''}`)
          .attr('aria-expanded', pinOf([pin], model.active?.ids[0]) === undefined ? 'false' : 'true')
          .attr('data-state', state)
          .class(styles.pin)
          // A wide label moves over the margin's edge into the column rather than out of the pane.
          .style({ left: px(pin.left), top: px((pin.top + pin.bottom) / 2 - Pins.size / 2), translate: `min(0px, calc(${px(pin.room)} - 100%)) 0` })
          .on('mouseenter', LayerMessage.Hovered({ id: first.id }))
          .on('mouseleave', payload => LayerMessage.Left({ id: first.id, at: hoverIntent.at(payload) }))
          .on('click', LayerMessage.PressedPin({ id: first.id }))
          .children(state !== 'failed' ? label : numbers.length > 1 ? `${label}!` : '!')
      )
    })

    const sent = model.showSent ? sentEntries(model.sent) : []
    const sentButtons = sent.map(entry =>
      h.button
        .key(`sent:${String(entry.mark.index)}`)
        .attr('type', 'button')
        .attr('data-annotations', 'sent-mark')
        .attr('data-sent-message', entry.mark.messageId)
        .attr('data-sent-index', String(entry.mark.index))
        .attr('aria-label', `Your annotation: ${entry.quote.text}`)
        .class(styles.sentMarks)
        .on('click', LayerMessage.OpenedSent({ messageId: entry.mark.messageId, index: entry.mark.index }))
        .on(
          'keydown',
          ({ key }) => (key === 'Enter' || key === ' ' ? LayerMessage.OpenedSent({ messageId: entry.mark.messageId, index: entry.mark.index }) : undefined),
          { preventDefault: true },
        )
        .children(`Your annotation: ${entry.quote.text}`),
    )

    const sentSheet = () => {
      if (model.sentOpen === null) return null
      const entry = sentEntry(model, model.sentOpen)
      if (entry === undefined) return null
      const reply = entry.item.reply
      return h.div
        .key('sent-sheet')
        .attr(layerUi, 'sent-sheet')
        .attr('data-annotations', 'sent-sheet')
        .attr('role', 'dialog')
        .attr('aria-label', 'Your annotation')
        .class(styles.popover)
        .style({ left: 'auto', right: '16px', top: '16px', maxHeight: 'calc(100vh - 32px)' })
        .children(
          h.p.class(styles.sentMeta).children(`Your annotation · Sent ${compactAge(entry.item.at, WallClock.currentTimeMillis())}`),
          h.blockquote.class(styles.sentQuote).children(entry.quote.text),
          entry.quote.comment !== '' && h.p.class(styles.sentMeta).children(entry.quote.comment),
          reply === null
            ? h.p.class(styles.sentMeta).children('No answer linked to this annotation.')
            : h.div.children(h.p.class(styles.sentMeta).children('Answered by the agent'), h.blockquote.class(styles.sentQuote).children(reply.excerpt)),
          h.div.class(styles.actions).children(
            reply !== null &&
              h.button
                .attr('type', 'button')
                .class(buttonClasses.secondarySm)
                .attr('data-annotations', 'show-answer')
                .on('click', LayerMessage.ShowAnswer({ messageId: reply.messageId }))
                .children('Show the answer'),
            h.button
              .attr('type', 'button')
              .class(buttonClasses.secondarySm)
              .attr('data-annotations', 'annotate-again')
              .on('click', LayerMessage.AnnotateAgain({ text: entry.quote.text, messageId: entry.quote.messageId }))
              .children('Annotate again'),
          ),
        )
    }

    return h.div
      .class(styles.host)
      .attr('data-annotations', 'layer')
      .onMount(
        Surface({
          annotations: model.annotations,
          active: model.active?.ids ?? [],
          reveal: model.reveal,
          pending: model.composing && model.selection !== null ? { text: model.selection.text, messageId: model.selection.messageId } : null,
          ...(sent.length === 0 ? {} : { sent: sent.map(entry => entry.mark) }),
        }).pipe(Mount.map(report => LayerMessage.Reported({ report }))),
      )
      .children(...pins, annotate(), card(), popover(), sentSheet(), ...sentButtons)
  },
})

export const AnnotationsLayer = AnnotationsLayerNoDeps.pipe(Component.provide([WriteDraft.layer, ReadSent.layer, UploadAnswer.layer]))

export default { component: AnnotationsLayer, events: IslandEvents } satisfies IslandModule
