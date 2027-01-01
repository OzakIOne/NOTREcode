import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { QuestionWaitingNoDeps, StartWaiting, WaitingMessage } from '../src/ui/question-waiting.ts'

/**
 * The "To answer" row of the thread line (owner, 29 December: the questions to answer stay among Status's rows). While a
 * form of several is docked above the box, the form draws its own questions part (`question-card.effect.test.ts`), so
 * this row keeps the visual reviews and the other threads and never shows the questions twice.
 */

const panel = 'panel-line-1'
const none = { questions: 0, reviews: 0, total: 0, threads: 0 }
const counts = (questions: number, reviews = 0) => ({ here: { questions, reviews }, elsewhere: none })

const row = Locator.attr('data-question-waiting', 'row')
const text = Locator.attr('data-question-waiting', 'text')
const questions = Locator.attr('data-question-waiting', 'questions')
const reviewsPart = Locator.attr('data-question-waiting', 'reviews')

const started = () =>
  Effect.map(HtmlScene.make(QuestionWaitingNoDeps, {}), s => {
    s.expectHas(StartWaiting.make()).resolve(StartWaiting, WaitingMessage.Started({ threadId: 't-1', panel }))
    return s
  })

describe('the To answer row of the thread line', () => {
  it.effect('draws nothing while no question waits on the person', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(0) }))
        .expect(row)
        .toBeAbsent()
    }),
  )

  it.effect('says how many wait, with its label and no fold or Open large', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(3) })).subscription(
        Subscription.keyOf('line', panel),
        WaitingMessage.LineChanged({ docked: false }),
      )
      s.expect(text).toHaveText('To answer 3 questions')
    }),
  )

  it.effect('draws no questions part before the composer channel has said whether a form is docked', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(3) }))
      s.expect(row).toBeAbsent()
    }),
  )

  it.effect('steps aside while a form of questions is docked over the box: the card draws that line itself', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(3) })).subscription(
        Subscription.keyOf('line', panel),
        WaitingMessage.LineChanged({ docked: true }),
      )
      s.expect(row).toBeAbsent()
    }),
  )

  it.effect('keeps the visual reviews while a form is docked, without the questions part or the label', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(3, 1) })).subscription(
        Subscription.keyOf('line', panel),
        WaitingMessage.LineChanged({ docked: true }),
      )
      s.expect(row).toExist().expect(reviewsPart).toHaveText('1 visual review').expect(questions).toBeAbsent()
    }),
  )
})
