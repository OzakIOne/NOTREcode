import { css } from '@notrecode/design/css'
import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

const ReviewRead = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  filesCount: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  files: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  additions: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  deletions: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  updatedAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  createdAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  agent: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
type ReviewRead = typeof ReviewRead.Type

const ReviewsAnswer = Schema.Array(ReviewRead)
const ReviewsWrapped = Schema.Struct({ reviews: Schema.Array(ReviewRead) })
const decodeReviews = Schema.decodeUnknownOption(ReviewsAnswer)
const decodeReviewsWrapped = Schema.decodeUnknownOption(ReviewsWrapped)

const ZenReview = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  status: Schema.String,
  filesCount: Schema.NullOr(Schema.Number),
  additions: Schema.NullOr(Schema.Number),
  deletions: Schema.NullOr(Schema.Number),
  updatedAt: Schema.NullOr(Schema.Number),
})
type ZenReview = typeof ZenReview.Type

const ReviewAction = Schema.Literals(['accept', 'request-changes', 'reject'])
type ReviewAction = typeof ReviewAction.Type

const reviewStyles = {
  calm: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
    flex: 'none',
    paddingInline: 2,
    paddingBlock: 2,
    textAlign: 'center',
  }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    flex: 'none',
    padding: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  cardHead: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 0.75,
    minWidth: 0,
  }),
  cardText: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    flex: '1 1 auto',
    minWidth: 0,
  }),
  cardTitle: css.class({
    margin: 0,
    color: 'fg',
    fontSize: 'base',
    fontWeight: 'medium',
    lineHeight: 'snug',
    overflowWrap: 'anywhere',
  }),
  cardSummary: css.class({
    margin: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    lineHeight: 'snug',
    overflowWrap: 'anywhere',
  }),
  actions: css.class({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 0.5,
  }),
}

const textOf = (value: string | null | undefined): string => (value === null || value === undefined ? '' : value.trim())

const titleOf = (title: string, summary: string, agent: string): string => {
  if (title !== '') return title
  if (summary !== '') return summary
  if (agent !== '') return 'Review from ' + agent
  return 'Review'
}

const toReview = (review: ReviewRead): ZenReview => {
  const title = textOf(review.title)
  const summary = textOf(review.summary)
  const agent = textOf(review.agent)
  return {
    id: review.id ?? '',
    threadId: review.threadId ?? '',
    title: titleOf(title, summary, agent),
    summary: title !== '' && summary !== '' && summary !== title ? summary : '',
    status: review.status ?? 'pending',
    filesCount: review.filesCount ?? review.files ?? null,
    additions: review.additions ?? null,
    deletions: review.deletions ?? null,
    updatedAt: review.updatedAt ?? review.createdAt ?? null,
  }
}

const reviewsOf = (raw: Schema.Json): Array<ZenReview> => {
  const direct = decodeReviews(raw)
  if (Option.isSome(direct)) return direct.value.map(toReview)
  const wrapped = decodeReviewsWrapped(raw)
  if (Option.isSome(wrapped)) return wrapped.value.reviews.map(toReview)
  return []
}

const statusLabel = (status: string): string => {
  if (status === 'accepted') return 'Accepted'
  if (status === 'rejected') return 'Rejected'
  if (status === 'changes-requested') return 'Changes requested'
  if (status === 'reviewing') return 'Reviewing'
  if (status === '') return 'Decided'
  return status
}

const changeStatText = (review: ZenReview): string => {
  const hasAdditions = review.additions !== null
  const hasDeletions = review.deletions !== null
  if (hasAdditions === false && hasDeletions === false) return ''
  const additions = review.additions ?? 0
  const deletions = review.deletions ?? 0
  return '+' + String(additions) + ' -' + String(deletions)
}

const ReviewTabModel = Schema.Struct({
  reviews: Schema.Array(ZenReview),
  loading: Schema.Boolean,
})

const ReviewTabMessage = UiSchema.TaggedEnum({
  Loaded: { reviews: Schema.Array(ZenReview) },
  RefreshPressed: {},
  ThreadOpened: { threadId: Schema.String, title: Schema.String },
  AcceptPressed: { reviewId: Schema.String },
  RequestChangesPressed: { reviewId: Schema.String },
  RejectPressed: { reviewId: Schema.String },
  Decided: {},
})

class LoadReviews extends Command.Service<LoadReviews>()('zen-review/LoadReviews', {
  args: {},
  success: ReviewTabMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invokeById('reviews.list', { limit: 40 }, { readOnly: true }).pipe(
          Effect.map(raw => ReviewTabMessage.Loaded({ reviews: reviewsOf(raw) })),
          Effect.orElseSucceed(() => ReviewTabMessage.Loaded({ reviews: [] })),
        )
    }),
  )
}

class DecideReview extends Command.Service<DecideReview>()('zen-review/Decide', {
  args: { reviewId: Schema.String, action: ReviewAction },
  success: ReviewTabMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ reviewId, action }: { readonly reviewId: string; readonly action: ReviewAction }) => {
        if (action === 'accept') {
          return client.invokeById('reviews.accept', { reviewId }).pipe(
            Effect.as(ReviewTabMessage.Decided()),
            Effect.orElseSucceed(() => ReviewTabMessage.Decided()),
          )
        }
        if (action === 'reject') {
          return client.invokeById('reviews.reject', { reviewId, reason: 'Rejected from Zen mobile.' }).pipe(
            Effect.as(ReviewTabMessage.Decided()),
            Effect.orElseSucceed(() => ReviewTabMessage.Decided()),
          )
        }
        return client.invokeById('reviews.requestChanges', { reviewId, text: 'Please revise these changes.' }).pipe(
          Effect.as(ReviewTabMessage.Decided()),
          Effect.orElseSucceed(() => ReviewTabMessage.Decided()),
        )
      }
    }),
  )
}

const ReviewTabDef = Html.component({
  name: 'ReviewTab',
  model: ReviewTabModel,
  message: ReviewTabMessage,
  events: IslandEvents,
})

const ReviewTabNoDeps = ReviewTabDef.make({
  init: $ => $.set({ reviews: [], loading: true }).run(LoadReviews.make()),
  update: {
    Loaded: ($, { reviews }) => $.evolve({ reviews, loading: false }),
    RefreshPressed: $ => $.evolve({ loading: true }).run(LoadReviews.make()),
    ThreadOpened: ($, { threadId, title }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId, title, project: '' } })),
    AcceptPressed: ($, { reviewId }) => $.run(DecideReview.make({ reviewId, action: 'accept' })),
    RequestChangesPressed: ($, { reviewId }) => $.run(DecideReview.make({ reviewId, action: 'request-changes' })),
    RejectPressed: ($, { reviewId }) => $.run(DecideReview.make({ reviewId, action: 'reject' })),
    Decided: $ => $.run(LoadReviews.make()),
  },
  view: (h, model) => {
    const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)
    const waiting = model.reviews.filter(review => review.status === 'pending')
    const decided = model.reviews.filter(review => review.status !== 'pending')

    const waitingCard = (review: ZenReview) => {
      const statText = changeStatText(review)
      return h.article
        .key(review.id)
        .attr('data-zen-review-row', review.id)
        .class(reviewStyles.card)
        .children(
          h.div
            .class(reviewStyles.cardHead)
            .children(
              h.div
                .class(reviewStyles.cardText)
                .children(
                  h.h3.class(reviewStyles.cardTitle).children(review.title),
                  review.summary !== '' && h.p.class(reviewStyles.cardSummary).children(review.summary),
                ),
              statText !== '' && h.span.class(zenStyles.badge).attr('data-zen-review-stat', '').children(statText),
            ),
          h.div.class(reviewStyles.actions).children(
            h.button
              .attr('type', 'button')
              .attr('data-zen-review-action', 'open-preview')
              .class(zenStyles.actionPrimary)
              .on('click', () => ReviewTabMessage.ThreadOpened({ threadId: review.threadId, title: review.title }))
              .children('Open in preview'),
            h.button
              .attr('type', 'button')
              .attr('data-zen-review-action', 'see-diff')
              .class(zenStyles.actionSecondary)
              .on('click', () => ReviewTabMessage.ThreadOpened({ threadId: review.threadId, title: review.title }))
              .children('See diff'),
            h.button
              .attr('type', 'button')
              .attr('data-zen-review-action', 'accept')
              .class(zenStyles.ghostControl)
              .on('click', () => ReviewTabMessage.AcceptPressed({ reviewId: review.id }))
              .children('Accept'),
            h.button
              .attr('type', 'button')
              .attr('data-zen-review-action', 'request-changes')
              .class(zenStyles.ghostControl)
              .on('click', () => ReviewTabMessage.RequestChangesPressed({ reviewId: review.id }))
              .children('Request changes'),
            h.button
              .attr('type', 'button')
              .attr('data-zen-review-action', 'reject')
              .class(zenStyles.actionDangerGhost)
              .on('click', () => ReviewTabMessage.RejectPressed({ reviewId: review.id }))
              .children('Reject'),
          ),
        )
    }

    const decidedRow = (review: ZenReview) =>
      h.button
        .key(review.id)
        .attr('type', 'button')
        .attr('data-zen-review-decided', review.id)
        .class(zenStyles.row)
        .on('click', () => ReviewTabMessage.ThreadOpened({ threadId: review.threadId, title: review.title }))
        .children(
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTitle).children(review.title),
              review.summary !== '' && h.span.class(zenStyles.rowMeta).children(review.summary),
            ),
          h.span
            .class(zenStyles.rowTrail)
            .children(h.span.class(zenStyles.badge).attr('data-zen-review-status', review.status).children(statusLabel(review.status))),
        )

    const calm = h.section
      .class(reviewStyles.calm)
      .attr('data-zen-review-calm', '')
      .children(
        h.h1.class(zenStyles.emptyTitle).children('Nothing waits for you'),
        h.p.class(zenStyles.emptyHint).children('A finished change shows up here with its preview.'),
      )

    const waitingCountLabel = `${String(waiting.length)} ${waiting.length === 1 ? 'change waits' : 'changes wait'} for you`
    const waitingSection = h.section
      .class(zenStyles.section)
      .children(h.h2.class(zenStyles.sectionTitle).children(waitingCountLabel), h.div.class(zenStyles.sectionList).children(...waiting.map(waitingCard)))

    const decidedSection = h.section
      .class(zenStyles.section)
      .children(h.h2.class(zenStyles.sectionTitle).children('Decided'), h.div.class(zenStyles.sectionList).children(...decided.map(decidedRow)))

    const header = h.header.class(zenStyles.tabHeader).children(
      h.h1.class(zenStyles.tabHeading).children('Review'),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-refresh-review')
        .attr('aria-label', 'Refresh reviews')
        .class(zenStyles.iconButton)
        .on('click', () => ReviewTabMessage.RefreshPressed())
        .children(glyph(iconMasks.refresh)),
    )

    const body = h.div
      .class(zenStyles.tabBody)
      .children(waiting.length === 0 && calm, waiting.length > 0 && waitingSection, decided.length > 0 && decidedSection)

    return h.div.class(zenStyles.tabsScreen).children(header, body)
  },
})

const component = ReviewTabNoDeps.pipe(Component.provide([LoadReviews.layer, DecideReview.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
