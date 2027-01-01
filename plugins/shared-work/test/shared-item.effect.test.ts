import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ReadSharedItem, ShareSharedItem, SharedItem, SharedItemMessage, SharedItemNoDeps } from '../src/ui/item.ts'
import { sharedItem } from '../src/ui-metadata.ts'

/**
 * The task in the Workstreams sheet (`workstream.item`): the exact public text the maintainer's list would carry, and
 * Share on that one task. An installation without a joined list, or a task the review refuses, leaves the sheet as it
 * was: no row, no button that would refuse.
 */

const id = 'ab12cd34'

/** The review of one task: the exact text a share publishes. */
const preview = {
  address: 'https://work.example.com',
  workspace: 'acme-docs',
  version: 3,
  epoch: 'epoch-1',
  publicItems: [{ id, title: 'Fix the broken links on the install page', text: 'Three links point at the old docs host.' }],
} as const

const box = Locator.attr('data-shared-item')
const share = Locator.attr('data-shared-item-share', id)

describe('the shared item of a work sheet', () => {
  it('is declared as data: one item of `workstream.item`, drawing only while its own operations are served', () => {
    assert.deepStrictEqual(sharedItem.slot, 'workstream.item')
    assert.deepStrictEqual(sharedItem.requires, ['sharedWork.list', 'sharedWork.preview', 'sharedWork.share'])
    assert.deepStrictEqual(sharedItem.source, { _tag: 'Island', module: '@notrecode/shared-work/ui/item' })
    assert.strictEqual(SharedItem !== undefined, true)
  })

  it.effect('scene: reading the sheet\u2019s item draws nothing yet, and a task the review answers shows what others will see', () =>
    Effect.gen(function* () {
      const reading = yield* HtmlScene.make(SharedItemNoDeps, {})
      reading
        .resolve(ReadSharedItem, SharedItemMessage.Read({ phase: 'reading', preview: null, id: '', maintainer: false }))
        .expect(box)
        .toBeAbsent()
      const s = yield* HtmlScene.make(SharedItemNoDeps, {})
      s.resolve(ReadSharedItem, SharedItemMessage.Read({ phase: 'open', preview, id, maintainer: true }))
        .expect(Locator.attr('data-shared-item', 'open'))
        .toExist()
        .expect(Locator.inside(box, Locator.attr('data-shared-item-title')))
        .toHaveText(preview.publicItems[0].title)
        .expect(Locator.inside(box, Locator.attr('data-shared-item-text')))
        .toHaveText(preview.publicItems[0].text)
        .click(share)
        .expectExact(ShareSharedItem.make({ preview }))
        .resolve(ShareSharedItem, SharedItemMessage.Shared({ notice: 'Shared with your list · version 4' }))
        .expect(Locator.attr('data-shared-item-notice'))
        .toHaveText('Shared with your list · version 4')
        .expect(share)
        .toBeAbsent()
    }),
  )

  it.effect('scene: a task already on the shared list says so, and offers no share', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedItemNoDeps, {})
      s.resolve(ReadSharedItem, SharedItemMessage.Read({ phase: 'shared', preview, id, maintainer: true }))
        .expect(Locator.attr('data-shared-item', 'shared'))
        .toHaveText(/^On the shared list\.$/u)
        .expect(share)
        .toBeAbsent()
    }),
  )

  // Planted fault: draw the box while the phase says nothing. A sheet with no joined list then holds an empty row and a
  // button that refuses, which is what this row of the plan must never do.
  it.effect('scene: nothing to say draws nothing at all, neither a row nor a button', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedItemNoDeps, {})
      s.resolve(ReadSharedItem, SharedItemMessage.Read({ phase: 'nothing', preview: null, id, maintainer: false }))
        .expect(box)
        .toBeAbsent()
        .expect(share)
        .toBeAbsent()
        .expect(Locator.attr('data-shared-item-error'))
        .toBeAbsent()
    }),
  )

  // Planted fault: draw the share for a contributor, and their sheet offers a verb the service refuses.
  it.effect('scene: a contributor’s sheet draws nothing of this plugin, even for a task it could share', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedItemNoDeps, {})
      s.resolve(ReadSharedItem, SharedItemMessage.Read({ phase: 'open', preview, id, maintainer: false }))
        .expect(box)
        .toBeAbsent()
        .expect(share)
        .toBeAbsent()
    }),
  )

  it.effect('story: a refused share keeps the text on screen and says why', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedItemNoDeps, {})
      s.resolve(ReadSharedItem, SharedItemMessage.Read({ phase: 'open', preview, id, maintainer: true }))
        .click(share)
        .resolve(ShareSharedItem, SharedItemMessage.ShareFailed({ message: 'This review no longer matches the shared work.' }))
        .expect(Locator.attr('data-shared-item-error'))
        .toHaveText('This review no longer matches the shared work.')
        .expect(Locator.inside(box, Locator.attr('data-shared-item-title')))
        .toHaveText(preview.publicItems[0].title)
    }),
  )
})
