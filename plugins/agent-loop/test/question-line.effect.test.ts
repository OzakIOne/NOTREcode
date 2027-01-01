import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { composerAnswers } from '@notrecode/web-plugin/composer-answers'
import { Effect } from 'effect'
import { QuestionWaitingNoDeps, StartWaiting, WaitingMessage } from '../src/ui/question-waiting.ts'

/**
 * The "To answer" row above the composer is the fold and the Open large of a form of several docked there (owner ask
 * tptqjkse): the row's chevron folds the form, its last button opens the first question large. Both are written to the
 * tab's composer channel, where the card reads them, so the row and the card never hold a copy of each other's state.
 */

const panel = 'panel-line-1'
const none = { questions: 0, reviews: 0, total: 0, threads: 0 }
const counts = (questions: number) => ({ here: { questions, reviews: 0 }, elsewhere: none })

const row = Locator.attr('data-question-waiting', 'row')
const text = Locator.attr('data-question-waiting', 'text')
const fold = Locator.attr('data-question-waiting', 'fold')
const large = Locator.attr('data-question-waiting', 'large')

const started = () =>
  Effect.map(HtmlScene.make(QuestionWaitingNoDeps, {}), s => {
    s.expectHas(StartWaiting.make()).resolve(StartWaiting, WaitingMessage.Started({ threadId: 't-1', panel }))
    return s
  })

describe('the To answer row over the composer', () => {
  it.effect('draws nothing while no question waits on the person', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(0) })).expect(row).toBeAbsent()
    }),
  )

  it.effect('says how many wait, and draws the fold and Open large only while a form of several is docked', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(3) }))
        .expect(text)
        .toHaveText('To answer 3 questions')
        .expect(fold)
        .toBeAbsent()
        .expect(large)
        .toBeAbsent()
        .subscription(
          Subscription.keyOf('line', panel),
          WaitingMessage.LineChanged({ docked: true, folded: false, large: 'q-1' }),
        )
        .expect(fold)
        .toHaveAttribute('aria-expanded', 'true')
        .expect(large)
        .toHaveAttribute('aria-label', 'Open the question large')
    }),
  )

  it.effect('the chevron folds the docked form through the channel, and Open large counts a press there', () =>
    Effect.gen(function* () {
      const s = yield* started()
      s.subscription(Subscription.keyOf('waiting', 't-1'), WaitingMessage.Loaded({ counts: counts(3) })).subscription(
        Subscription.keyOf('line', panel),
        WaitingMessage.LineChanged({ docked: true, folded: false, large: 'q-1' }),
      )
      s.click(fold)
      assert.isTrue(composerAnswers.of(panel).current().folded, 'the fold is written to the composer channel')
      // The card publishes the first question it opens large; the row's press counts on the same channel.
      composerAnswers.of(panel).publish({ ...composerAnswers.of(panel).current(), large: 'q-1' })
      s.click(large)
      assert.strictEqual(composerAnswers.of(panel).current().largePressed, 1, 'Open large is counted on the channel')
    }),
  )
})
