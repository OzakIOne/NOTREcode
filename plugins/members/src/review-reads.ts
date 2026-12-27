import { contributeEach, type EachContribution, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { narrowed, type ThreadReadsOptions } from './thread-rows.ts'

const ReviewRow = Schema.StructWithRest(Schema.Struct({ threadId: Schema.String }), [Schema.Record(Schema.String, Schema.Unknown)])
type ReviewRow = typeof ReviewRow.Type
const decodeReview = Schema.decodeUnknownEffect(ReviewRow)
const decodeNamed = Schema.decodeUnknownOption(Schema.Struct({ reviewId: Schema.String }))

/**
 * A review holds what a thread changed and what its agent said, so reading it follows the right to read that thread. Its
 * operations name a review, not a thread, which is looked up here. Selected by id: members does not depend on the reviews
 * plugin.
 */
export const makeReviewReads = (options: ThreadReadsOptions): ReadonlyArray<EachContribution> => {
  const readable = (rows: ReadonlyArray<ReviewRow>) =>
    Effect.map(options.readableIds([...new Set(rows.map(row => row.threadId))]), known => rows.filter(row => known.has(row.threadId)))

  return [
    narrowed(options, 'reviews.list', Schema.Unknown, Schema.Array(ReviewRow), readable),
    contributeEach({
      select: operation => operation.id === 'reviews.get',
      build: () => ({
        phase: 'admit',
        name: 'admit-reviews.get',
        guard: input =>
          Effect.gen(function* () {
            const id = Option.getOrUndefined(decodeNamed(input))?.reviewId
            if (id === undefined || (yield* options.readsAll(yield* CurrentInvocation))) return Verdict.allow
            const kernel = yield* Kernel
            const found = yield* kernel.invokeEncoded('reviews.get', { reviewId: id }).pipe(options.asLookup, Effect.flatMap(decodeReview), Effect.option)
            // An id nobody knows goes on to the operation, which says so itself.
            if (Option.isNone(found) || (yield* readable([found.value])).length > 0) return Verdict.allow

            return Verdict.deny(`there is no review ${id} you may read; \`notre review list\` shows the ones you do`)
          }),
      }),
    }),
  ]
}
