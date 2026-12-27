// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui-contribution'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect, Schema } from 'effect'
import { previewReviewAction } from '../src/ui-metadata.ts'
import { Message, OpenPreviewNoDeps, ReadParams } from '../src/ui/preview-action.ts'

/**
 * "Open in preview" on a review's card (`review.card.actions`): processes' item opens the thread's own preview panel, so
 * a person deciding on a review can try the app the change built. It names the review's `threadId` explicitly rather
 * than `page.processes.preview.open`, which fills in the focused thread.
 */

const button = Locator.attr('data-action', 'open-in-preview')

describe('the review card Open in preview action', () => {
  it('is a review.card.actions slot item whose island is the processes preview-action button', () => {
    assert.isTrue(Schema.is(UiContribution)(previewReviewAction))
    assert.strictEqual(previewReviewAction.slot, 'review.card.actions')
    assert.strictEqual(previewReviewAction.source._tag, 'Island')
    assert.strictEqual(previewReviewAction.source._tag === 'Island' ? previewReviewAction.source.module : '', '@notrecode/processes/ui/preview-action')
  })

  it.effect("a press opens the preview panel on the card's own thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OpenPreviewNoDeps, {})
      s.resolve(ReadParams, Message.Params({ threadId: 't7' }))
      s.expect(button).toHaveText('Open in preview')
      s.click(button).emitted(IslandEvents.OpenPanel({ kind: 'preview', params: { threadId: 't7' } }))
    }),
  )
})
