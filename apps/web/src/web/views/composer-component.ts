import { Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'
import { classes } from '@maocode/web-plugin/design'
import { PluginComposer } from '@maocode/web-plugin/composer'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { ComposerEditor, defineComposerEditor } from './composer-editor.ts'
import { ComposerFacts, composerAnswers, composerChannels, sendAnswer } from './composer-facts.ts'
import { RecallStep } from './composer-recall.ts'
import { RunControlFacts, runControlChannels } from './run-control-facts.ts'
import { adoptDrawn } from './echoes.ts'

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
  /** The tab's run control drew: the question it waits on decides whether this field answers it. */
  ReceivedRun: { run: RunControlFacts },
  /** The tab's answer channel moved (`composerAnswers`): the chip closed, maybe from the page's command. */
  ReceivedAnswer: { dismissed: Schema.String },
  Typed: { value: Schema.String },
  Recalled: { step: RecallStep },
  Submitted: {},
  SubmittedNow: {},
  SubmittedQueue: {},
  /** The form's submit: the composer bar's Send seat while a question waits. */
  SubmittedForm: {},
  SharedRevision: { draftId: Schema.String, seq: Schema.Number },
  EditedByOther: { participant: Schema.String, at: Schema.Number },
  ClosedAnswering: {},
})
export type ComposerMessage = typeof ComposerMessage.Type

/** What the composer asks the thread view to do: the same messages its Foldkit form sent. */
export const ComposerEvents = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  /** ↑, ↓ or Escape walked the recall of the thread's earlier messages (`composer-recall.ts`). */
  Recalled: { step: RecallStep },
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
  properties: { value: Schema.String, recalling: Schema.Boolean },
  events: { [ComposerEditor.drafted]: Schema.Struct({ value: Schema.String }), [ComposerEditor.recalled]: Schema.Struct({ step: RecallStep }) },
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
  }),
  // Slack's and iMessage's reply-in-place chip: who the field answers, quiet, and its × to write a normal message instead.
  answering: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.25,
    marginTop: 1,
    marginInline: 2,
    minHeight: '24px',
    paddingInline: 1,
    paddingInlineEnd: '2px',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'xs',
    phone: { marginInline: 1.5 },
  }),
  answeringName: css.class({ color: 'fg', fontWeight: 'medium' }),
  // A small × that keeps the chip one quiet line; a finger gets 44 px from an invisible box around it (the visual stays 20).
  answeringClose: css.class({
    position: 'relative',
    // Over the field below it, so the hit box's lower half reaches the finger too.
    zIndex: 1,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { '&::after': { content: '""', position: 'absolute', inset: '-12px' } },
    touch: { '&::after': { content: '""', position: 'absolute', inset: '-12px' } },
  }),
  answeringIcon: css.class({ width: '12px', height: '12px' }),
}

const ComposerModel = Schema.Struct({
  facts: ComposerFacts,
  /** What the field shows: the person's own typing, ahead of the thread view's draw by the echoes still in flight. */
  draft: Schema.String,
  /** Drafts reported up and not drawn back yet, oldest first. */
  echoes: Schema.Array(Schema.String),
  /** The tab's run control, as its card reads it (`run-control-facts.ts`). */
  run: RunControlFacts,
  /** The question whose Answering chip was closed (`composerAnswers`). */
  dismissed: Schema.String,
  panel: Schema.String,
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
export const receive = (model: Pick<ComposerModel, 'draft' | 'echoes'>, facts: ComposerFacts) => {
  const field = adoptDrawn({ drawn: facts.draft, field: model.draft, echoes: model.echoes })
  return { facts, draft: field.field, echoes: field.echoes }
}

/**
 * Who the composer answers: the question the run waits on takes its own words, the reader may answer, no answer is on
 * its way and its chip was not closed; `''` writes a normal message.
 */
const answerAsOf = (options: { readonly facts: ComposerFacts; readonly run: RunControlFacts; readonly dismissed: string }): string =>
  options.facts.answerWait &&
  options.run.mayDecide &&
  !options.run.answering &&
  options.run.question?.allowCustom === true &&
  options.run.question.id !== options.dismissed
    ? options.run.pendingApproval?.request?.agent || 'the agent'
    : ''

const answerAs = (model: ComposerModel) => answerAsOf({ facts: model.facts, run: model.run, dismissed: model.dismissed })

type Send = Extract<typeof ComposerEvents.Type, { readonly _tag: 'Submitted' | 'SubmittedNow' | 'SubmittedQueue' }>

/** A send under the Answering chip answers the question (the card adds its picks) and empties the field; any other goes up. */
const send = <S extends { emit(event: typeof ComposerEvents.Type): S }>(
  $: { readonly model: ComposerModel; evolve(fields: { draft: string; echoes: ReadonlyArray<string> }): S; emit(event: Send): S },
  event: Send,
): S =>
  sendAnswer({ panel: $.model.panel, custom: $.model.draft })
    ? $.evolve({ draft: '', echoes: [...$.model.echoes, ''] }).emit(ComposerEvents.Typed({ value: '' }))
    : $.emit(event)

export const Composer = ComposerDef.make({
  init: $ => {
    const facts = composerChannels.of($.props.panel).current()
    const panel = $.props.panel
    return $.set({
      facts,
      draft: facts.draft,
      echoes: [],
      run: runControlChannels.of(panel).current(),
      dismissed: composerAnswers.of(panel).current().dismissed,
      panel,
    })
  },
  subscriptions: $ => [
    Subscription.make('facts', composerChannels.of($.props.panel).changes.pipe(Stream.map(facts => ComposerMessage.Received({ facts })))),
    Subscription.make('run', runControlChannels.of($.props.panel).changes.pipe(Stream.map(run => ComposerMessage.ReceivedRun({ run })))),
    Subscription.make(
      'answer',
      composerAnswers.of($.props.panel).changes.pipe(Stream.map(answer => ComposerMessage.ReceivedAnswer({ dismissed: answer.dismissed }))),
    ),
  ],
  update: {
    Received: ($, { facts }) => $.set({ ...$.model, ...receive($.model, facts) }),
    ReceivedRun: ($, { run }) => $.evolve({ run }),
    ReceivedAnswer: ($, { dismissed }) => $.evolve({ dismissed }),
    Typed: ($, { value }) => $.evolve({ draft: value, echoes: [...$.model.echoes, value] }).emit(ComposerEvents.Typed({ value })),
    Recalled: ($, { step }) => $.emit(ComposerEvents.Recalled({ step })),
    Submitted: $ => send($, ComposerEvents.Submitted()),
    SubmittedNow: $ => send($, ComposerEvents.SubmittedNow()),
    SubmittedQueue: $ => send($, ComposerEvents.SubmittedQueue()),
    // Only the bar's Send seat submits the form, and while a question waits it queues what it does not answer.
    SubmittedForm: $ => send($, $.model.facts.answerWait ? ComposerEvents.SubmittedQueue() : ComposerEvents.Submitted()),
    SharedRevision: ($, { draftId, seq }) => $.emit(ComposerEvents.SharedRevision({ draftId, seq })),
    EditedByOther: ($, { participant, at }) => $.emit(ComposerEvents.EditedByOther({ participant, at })),
    ClosedAnswering: $ => {
      const channel = composerAnswers.of($.model.panel)
      const dismissed = $.model.run.question?.id ?? ''
      channel.publish({ ...channel.current(), dismissed })
      return $.evolve({ dismissed })
    },
  },
  view: (h, model) => {
    const facts = model.facts
    const as = answerAs(model)
    // The page's commands (`page.composer.send`, `page.composer.answering.close`) read who the field answers here.
    const channel = composerAnswers.of(model.panel)
    channel.publish({ ...channel.current(), as, typing: as !== '' && model.draft.trim() !== '' })
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    return h.div.children(
      ...(as === ''
        ? []
        : [
            h.div
              .key('answering')
              .attr('id', id('composer-answering'))
              .attr('data-part', 'composer-answering')
              .class(styles.answering)
              .children(
                h.span.children('Answering ', h.span.class(styles.answeringName).children(as)),
                h.button
                  .attr('type', 'button')
                  .attr('id', id('composer-answering-close'))
                  .attr('aria-label', 'Write a message instead')
                  .attr('data-tip', 'Write a message instead')
                  .class(styles.answeringClose)
                  .on('click', ComposerMessage.ClosedAnswering())
                  .children(h.span.attr('aria-hidden', 'true').class(`${iconMasks.close} ${styles.answeringIcon}`)),
              ),
          ]),
      h.div
        .key('mentions')
        .attr('data-part', 'mentions')
        .attr('data-thread', facts.threadId)
        .attr('data-menu-id', id('mentions'))
        .onMount(Mentions({}).pipe(Mount.map(() => Component.noop))),
      h.form
        .key('composer')
        .attr('id', id('composer'))
        .attr('data-part', 'composer')
        .class(styles.field)
        .on('submit', ComposerMessage.SubmittedForm())
        .children(
          Editor(h)
            .attr('id', id('message-draft'))
            .attr('data-part', 'composer-editor')
            .class(classes(styles.input, PluginComposer.field))
            .attr('aria-label', 'Message')
            // DSH's field says what it takes: the two keys that open its menus ride along after the words.
            .attr(
              'placeholder',
              as !== ''
                ? 'Type your own answer…'
                : facts.busy
                  ? facts.answerWait
                    ? 'Or write a message'
                    : facts.busyEnter === 'queue'
                      ? 'Queue a message for after this turn'
                      : 'Steer the turn at its next step'
                  : `${facts.threadId === '' ? 'Ask anything' : 'Reply'}   @ mention · / commands`,
            )
            .value(model.draft)
            .recalling(facts.recalling && facts.draft === model.draft)
            .on(ComposerEditor.drafted, ({ value }) => ComposerMessage.Typed({ value }))
            .on(ComposerEditor.recalled, ({ step }) => ComposerMessage.Recalled({ step }))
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
