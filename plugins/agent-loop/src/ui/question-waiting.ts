import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { composerAnswers } from '@notrecode/web-plugin/composer-answers'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { stackBanner, stackCard } from '@notrecode/web-plugin/stack-card'
import { Effect, Schema, Stream } from 'effect'
import { questionsWaiting } from '../question-contracts.ts'
import { questionChanges } from './question-changes.ts'

/**
 * What waits for the person's answer, as one line among the rows Status opens (owner 2026-12-29: "shouldnt the stuff to
 * answer be there too?", with nine waiting in other threads they could not find): `To answer 2 questions · 1 visual
 * review · 9 in 3 other threads`. Each part is a press: the thread's questions open the Questions panel on the thread,
 * its reviews the Visual reviews panel, the other threads the Questions panel across threads. Borrowed: GitHub's
 * notification count beside "Review requests", Linear's inbox count in the sidebar. It reads `questions.waiting` again on
 * every write to a question that waits on the person; nothing waiting draws nothing.
 */

const Counts = Schema.Struct({
  here: Schema.Struct({ questions: Schema.Int, reviews: Schema.Int }),
  elsewhere: Schema.Struct({ questions: Schema.Int, reviews: Schema.Int, total: Schema.Int, threads: Schema.Int }),
})
type Counts = typeof Counts.Type

export const WaitingMessage = UiSchema.TaggedEnum({
  Started: { threadId: Schema.String, panel: Schema.String },
  Loaded: { counts: Counts },
  Failed: {},
  Opened: { panel: Schema.Literals(['questions', 'reviews', 'elsewhere']) },
  /** Whether a form of several is docked above the box: the card then draws its own questions part. */
  LineChanged: { docked: Schema.Boolean },
})

const Model = Schema.Struct({
  threadId: Schema.String,
  panel: Schema.String,
  counts: Schema.NullOr(Counts),
  /** `null` until the composer channel says whether a form of several is docked: the questions part waits for that answer. */
  docked: Schema.NullOr(Schema.Boolean),
})

export class StartWaiting extends Command.Service<StartWaiting>()('question-waiting/Start', { args: {}, success: WaitingMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const threadId = params['threadId'] ?? ''
      const panel = params['panel'] ?? ''

      return () => Effect.succeed(WaitingMessage.Started({ threadId, panel }))
    }),
  )
}

/** Whether a form of several is docked over this tab's box, as the composer channel holds it. */
const followLine = (panel: string) =>
  composerAnswers.of(panel).changes.pipe(Stream.map(answer => WaitingMessage.LineChanged({ docked: answer.docked !== '' })))

/** The counts, read again after each burst of question writes; a server without the operation leaves the row away. */
const readWaiting = (threadId: string) =>
  LiveRead.follow({
    changes: questionChanges(''),
    read: KernelClient.use(client => client.invoke(questionsWaiting, { threadId })).pipe(Effect.map(counts => WaitingMessage.Loaded({ counts }))),
    failed: () => WaitingMessage.Failed(),
  })

const plural = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`

/** The parts the line says, in order: this thread's questions, its reviews, then the other threads. Empty: nothing waits. */
export const waitingParts = (counts: Counts): ReadonlyArray<{ readonly panel: 'questions' | 'reviews' | 'elsewhere'; readonly text: string }> => {
  const elsewhere = counts.elsewhere.total
  return [
    ...(counts.here.questions > 0 ? [{ panel: 'questions' as const, text: plural(counts.here.questions, 'question', 'questions') }] : []),
    ...(counts.here.reviews > 0 ? [{ panel: 'reviews' as const, text: plural(counts.here.reviews, 'visual review', 'visual reviews') }] : []),
    ...(elsewhere > 0
      ? [
          {
            panel: 'elsewhere' as const,
            text:
              counts.elsewhere.threads > 1
                ? `${String(elsewhere)} in ${String(counts.elsewhere.threads)} other threads`
                : counts.elsewhere.threads === 1
                  ? `${String(elsewhere)} in another thread`
                  : `${String(elsewhere)} outside a thread`,
          },
        ]
      : []),
  ]
}

/** What each part's press opens: the panel kinds `ui-metadata.ts` declares, on this thread or across threads. */
const panelOf = (panel: 'questions' | 'reviews' | 'elsewhere', threadId: string) =>
  panel === 'reviews'
    ? IslandEvents.OpenPanel({ kind: 'questions.reviews', params: { thread: threadId } })
    : IslandEvents.OpenPanel({ kind: 'questions.questions', params: panel === 'questions' ? { thread: threadId } : {} })

const styles = {
  host: css.class({ display: 'contents' }),
  // One line, cut to an ellipsis at the row's edge, as the other rows.
  text: css.class({
    flex: '1',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    // The cut would also clip the 44 px a finger gets around each part: the text keeps that room above and below.
    touch: { $raw: { paddingBlock: '12px', marginBlock: '-12px' } },
    phone: { $raw: { paddingBlock: '12px', marginBlock: '-12px' } },
  }),
  label: css.class({ color: 'fg', fontWeight: 'semibold' }),
  part: css.class({
    position: 'relative',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    cursor: 'pointer',
    textDecorationLine: 'underline',
    textDecorationColor: 'border-strong',
    textUnderlineOffset: '3px',
    _hover: { textDecorationColor: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    // A finger gets 44 px around the word, as the rows' buttons give it, without making the line taller.
    touch: { '&::after': { content: '""', position: 'absolute', inset: 'min(0px, calc((100% - 44px) / 2))' } },
    phone: { '&::after': { content: '""', position: 'absolute', inset: 'min(0px, calc((100% - 44px) / 2))' } },
  }),
  elsewhere: css.class({ color: 'fg-muted' }),
}

const Def = Html.component({ name: 'QuestionWaiting', model: Model, message: WaitingMessage, events: IslandEvents })

export const QuestionWaitingNoDeps = Def.make({
  init: $ => $.set({ threadId: '', panel: '', counts: null, docked: null }).run(StartWaiting.make()),
  subscriptions: ({ model }) => [
    model.threadId !== '' && Subscription.make('waiting', model.threadId, readWaiting),
    model.panel !== '' && Subscription.make('line', model.panel, followLine),
  ],
  update: {
    Started: ($, { threadId, panel }) => $.evolve({ threadId, panel }),
    Loaded: ($, { counts }) => $.evolve({ counts }),
    // A count that cannot be read keeps the one drawn; with none, the row stays away.
    Failed: $ => $,
    Opened: ($, { panel }) => $.emit(panelOf(panel, $.model.threadId)),
    LineChanged: ($, { docked }) => $.evolve({ docked }),
  },
  view: (h, model) => {
    // A docked form of several draws its own questions part above the box (`question-card.ts`): the row keeps the rest. Until the
    // channel has answered, the questions part stays away, so a form docked at mount never shows twice.
    const parts = (model.counts === null ? [] : waitingParts(model.counts)).filter(part => model.docked === false || part.panel !== 'questions')
    const row =
      parts.length === 0
        ? null
        : h.div
            .key('row')
            .class(classes(stackCard, stackBanner.bar))
            .attr('data-question-waiting', 'row')
            .children(
              h.span.class(stackBanner.lead).attr('aria-hidden', 'true').children(h.span.class(iconMasks.chat)),
              h.span
                .class(styles.text)
                .attr('data-question-waiting', 'text')
                .children(
                  ...(model.docked === true ? [] : [h.span.class(styles.label).attr('data-banner-title', '').children('To answer')]),
                  ...parts.flatMap((part, index) => [
                    index === 0 ? (model.docked === true ? '' : ' ') : ' · ',
                    h.button
                      .key(part.panel)
                      .attr('type', 'button')
                      .attr('data-question-waiting', part.panel)
                      .class(classes(styles.part, part.panel === 'elsewhere' ? styles.elsewhere : ''))
                      .on('click', WaitingMessage.Opened({ panel: part.panel }))
                      .children(part.text),
                  ]),
                ),
            )
    return h.div.class(styles.host).attr('data-question-waiting', 'host').children(row)
  },
})

export const QuestionWaiting = QuestionWaitingNoDeps.pipe(Component.provide([StartWaiting.layer], { local: true }))

export default { component: QuestionWaiting, events: IslandEvents } satisfies IslandModule
