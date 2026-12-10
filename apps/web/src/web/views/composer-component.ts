import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes } from '@maocode/web-plugin/design'
import { PluginComposer } from '@maocode/web-plugin/composer'
import { css } from '../design/css.ts'
import { ComposerEditor, defineComposerEditor } from './composer-editor.ts'
import { ComposerFacts, composerChannels } from './composer-facts.ts'
import { RecallStep } from './composer-recall.ts'
import { adoptDrawn } from './echoes.ts'
import { DraftCaret } from './image-draft.ts'

/**
 * A thread tab's composer field as an Effect UI component (`plans/30-effect-ui.md`, phase 3): the growing draft and its
 * keys, and the hosts the `@` completion and the shared draft's carets mount into. It is the top
 * of the composer card; the card's control row (attach, plan, model, context, Send) is the thread panel's own region
 * (`thread-regions.ts`). The thread view keeps the draft, the files and the run (`composer-facts.ts`): every edit is
 * reported up as it happens, and every draw of the thread view comes back down through the panel's channel.
 *
 * A keystroke races its own echo: the field holds "ab" while the thread view still draws "a". The drafts this component
 * reported and has not seen drawn back are its `echoes`, and a fact that is one of them is late, not new; any other
 * draft (a command typed it, a send cleared it, another person's edit arrived) replaces the field's.
 */

const ComposerProps = Schema.Struct({
  /** The layout's panel id: the channel the thread view publishes this tab's facts on. */
  panel: Schema.String,
})

export const ComposerMessage = UiSchema.TaggedEnum({
  Received: { facts: ComposerFacts },
  Typed: { value: Schema.String },
  Recalled: { step: RecallStep },
  OpenedImage: { imageRef: Schema.String },
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  SharedRevision: { draftId: Schema.String, seq: Schema.Number },
  EditedByOther: { participant: Schema.String, at: Schema.Number },
})
export type ComposerMessage = typeof ComposerMessage.Type

/** What the composer asks the thread view to do: the same messages its Foldkit form sent. */
export const ComposerEvents = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  /** ↑, ↓ or Escape walked the recall of the thread's earlier messages (`composer-recall.ts`). */
  Recalled: { step: RecallStep },
  OpenedImage: { imageRef: Schema.String },
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  /** The shared draft and the revision the field shows (multiplayer M9): a send claims it; `draftId: ''` once local. */
  SharedRevision: { draftId: Schema.String, seq: Schema.Number },
  /** Another person's edit reached the shared draft. */
  EditedByOther: { participant: Schema.String, at: Schema.Number },
})

/**
 * The `@` completion binds the field, its list and its keys (`mention-composer.ts`, loaded with this mount). It reports
 * no message: a pick reaches this composer as an `input` event on the field, the same one typing produces.
 */
export const Mentions = Mount.makeStream('ComposerMentions', { args: {} }, (element: Element) =>
  Stream.unwrap(Effect.promise(() => import('./mention-composer.ts')).pipe(Effect.map(widget => widget.compose({ element })))),
)

/** The shared draft: presence on mount, the CRDT binder only once a second person watches (`composer-presence.ts`). */
export const SharedDraft = Mount.makeStream('ComposerSharedDraft', { args: { threadId: Schema.String } }, (element: Element, { threadId }) =>
  Stream.unwrap(
    Effect.promise(() => import('./composer-presence.ts')).pipe(
      Effect.map(gate =>
        gate.compose<ComposerMessage>({
          element,
          threadId,
          updated: ({ value }) => ComposerMessage.Typed({ value }),
          revision: revision => ComposerMessage.SharedRevision(revision),
          edited: edit => ComposerMessage.EditedByOther(edit),
        }),
      ),
    ),
  ),
)

defineComposerEditor()

/** The field (`composer-editor.ts`): its draft is a plain property, written whenever the Model's draft changes. */
export const Editor = Html.customElement({
  tag: ComposerEditor.tag,
  properties: { value: Schema.String, recalling: Schema.Boolean, imageTokens: Schema.Array(Schema.String), draftCaret: Schema.NullOr(DraftCaret) },
  events: {
    [ComposerEditor.drafted]: Schema.Struct({ value: Schema.String }),
    [ComposerEditor.recalled]: Schema.Struct({ step: RecallStep }),
    [ComposerEditor.openedImage]: Schema.Struct({ imageRef: Schema.String }),
  },
})

const styles = {
  field: css.class({ position: 'relative', display: 'flex', minWidth: 0 }),
  input: css.class({
    position: 'relative',
    display: 'block',
    flex: 1,
    boxSizing: 'border-box',
    minWidth: 0,
    minHeight: '44px',
    // DSH's editor grows to about 14 lines, then scrolls; a short window keeps it to 30 % so the conversation stays in
    // sight while drafting (owner round 17, r17-img14).
    maxHeight: 'min(40dvh, max(30dvh, calc(100dvh - 480px)))',
    overflowY: 'auto',
    paddingTop: 1.5,
    paddingBottom: 0.5,
    paddingInline: 2,
    border: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    fontFamily: 'inherit',
    fontWeight: 'inherit',
    lineHeight: 'tight',
    // `web.fontSize`, set on the thread panel: the draft reads at the size of the conversation it joins.
    $raw: { fontSize: 'var(--mao-conversation-text, 14px)' },
    phone: { paddingInline: 1.5 },
    '& [data-image-reference]': { color: 'accent', cursor: 'zoom-in', borderRadius: 'sm', backgroundColor: 'bg-muted', paddingInline: 0.5 },
  }),
}

const ComposerModel = Schema.Struct({
  facts: ComposerFacts,
  /** What the field shows: the person's own typing, ahead of the thread view's draw by the echoes still in flight. */
  draft: Schema.String,
  /** Drafts reported up and not drawn back yet, oldest first. */
  echoes: Schema.Array(Schema.String),
})
type ComposerModel = typeof ComposerModel.Type

const ComposerDef = Html.component({
  name: 'Composer',
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
})

/** The field after the thread view drew `facts`: its own draft while the draw is one of its echoes, the drawn one otherwise. */
export const receive = (model: ComposerModel, facts: ComposerFacts): ComposerModel => {
  const field = adoptDrawn({ drawn: facts.draft, field: model.draft, echoes: model.echoes })
  return { facts, draft: field.field, echoes: field.echoes }
}

export const Composer = ComposerDef.make({
  init: $ => {
    const facts = composerChannels.of($.props.panel).current()
    return $.set({ facts, draft: facts.draft, echoes: [] })
  },
  subscriptions: $ => [Subscription.make('facts', composerChannels.of($.props.panel).changes.pipe(Stream.map(facts => ComposerMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => $.set(receive($.model, facts)),
    Typed: ($, { value }) => $.evolve({ draft: value, echoes: [...$.model.echoes, value] }).emit(ComposerEvents.Typed({ value })),
    Recalled: ($, { step }) => $.emit(ComposerEvents.Recalled({ step })),
    OpenedImage: ($, { imageRef }) => $.emit(ComposerEvents.OpenedImage({ imageRef })),
    Submitted: $ => $.emit(ComposerEvents.Submitted()),
    SubmittedNow: $ => $.emit(ComposerEvents.SubmittedNow()),
    SubmittedQueue: $ => $.emit(ComposerEvents.SubmittedQueue()),
    SharedRevision: ($, { draftId, seq }) => $.emit(ComposerEvents.SharedRevision({ draftId, seq })),
    EditedByOther: ($, { participant, at }) => $.emit(ComposerEvents.EditedByOther({ participant, at })),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    return h.div.children(
      h.div
        .attr('data-part', 'mentions')
        .attr('data-thread', facts.threadId)
        .attr('data-menu-id', id('mentions'))
        .onMount(Mentions({}).pipe(Mount.map(() => Component.noop))),
      h.form
        .attr('id', id('composer'))
        .attr('data-part', 'composer')
        .class(styles.field)
        .on('submit', ComposerMessage.Submitted())
        .children(
          Editor(h)
            .attr('id', id('message-draft'))
            .attr('data-part', 'composer-editor')
            .class(classes(styles.input, PluginComposer.field))
            .attr('aria-label', 'Message')
            // DSH's field says what it takes: the two keys that open its menus ride along after the words.
            .attr(
              'placeholder',
              facts.busy
                ? facts.busyEnter === 'queue'
                  ? 'Queue a message for after this turn'
                  : 'Steer the turn at its next step'
                : `${facts.threadId === '' ? 'Ask anything' : 'Reply'}   @ mention · / commands`,
            )
            .imageTokens(facts.pending.flatMap(file => (file.imageRef === undefined ? [] : [file.imageRef])))
            .value(model.draft)
            .draftCaret(facts.draftCaret ?? null)
            .recalling(facts.recalling && facts.draft === model.draft)
            .on(ComposerEditor.drafted, ({ value }) => ComposerMessage.Typed({ value }))
            .on(ComposerEditor.recalled, ({ step }) => ComposerMessage.Recalled({ step }))
            .on(ComposerEditor.openedImage, ({ imageRef }) => ComposerMessage.OpenedImage({ imageRef }))
            .on(
              'keydown',
              ({ key, shift, alt, meta, ctrl, composing }) => {
                if (composing) return undefined
                // While a turn runs (DSH): Enter does what `web.busyEnter` says (queue by default, or steer at the next
                // step), Alt+Enter the other, Mod+Enter interrupts the turn and sends now.
                const queue = ComposerMessage.SubmittedQueue()
                const steer = ComposerMessage.Submitted()
                if (key === 'Enter' && alt && !shift && facts.busy) return facts.busyEnter === 'queue' ? steer : queue
                if (key !== 'Enter' || shift || alt) return undefined
                if (facts.busy && (meta || ctrl)) return ComposerMessage.SubmittedNow()
                if (!facts.busy) return ComposerMessage.Submitted()
                return facts.busyEnter === 'queue' ? queue : steer
              },
              { preventDefault: true },
            ),
          // Keyed by thread: the mount starts when a thread opens and restarts when another one shows, and its element is
          // the caret overlay's container (the shared-draft binder draws the other people's carets there).
          ...(facts.threadId === ''
            ? []
            : [
                h.div
                  .key(facts.threadId)
                  .attr('data-part', 'composer-cursors')
                  .attr('aria-hidden', 'true')
                  .onMount(SharedDraft({ threadId: facts.threadId })),
              ]),
        ),
    )
  },
})
