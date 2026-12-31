import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { AskEdit, askedWords, EditAskBannerMessage, EditAskBannerNoDeps, LoadLookOnly, lookOnlyWords } from '../src/ui/edit-ask-banner.ts'
import { editAskBanner } from '../src/ui-metadata.ts'

/**
 * The thread's one Ask to edit (owner, 30 Dec: "we shouldnt have that 10 times on the screen … maybe just have it in a
 * banner"): inside the "View only" line in the composer's place, said once for every card and page of the thread.
 */

const line = Locator.attr('data-part', 'view-only')
const ask = Locator.attr('data-edit-ask-action')
const wide = Locator.attr('data-edit-ask-words', 'wide')
const narrow = Locator.attr('data-edit-ask-words', 'narrow')

describe('the thread’s View only line with Ask to edit', () => {
  it.effect('scene: a person who may only look reads one row, View only and what it means, with Ask to edit; a press asks once, then the row says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EditAskBannerNoDeps, {})
      s.resolve(LoadLookOnly, EditAskBannerMessage.Loaded({ lookOnly: true }))
        .expect(line)
        .toHaveCount(1)
        .expect(line)
        .toHaveAttribute('data-edit-ask', 'idle')
        .expect(wide)
        .toHaveText(lookOnlyWords.wide)
        .expect(narrow)
        .toHaveText(lookOnlyWords.narrow)
        .expect(ask)
        .toHaveText('Ask to edit')
      s.click(ask).expect(ask).toHaveText('Asking…').expect(ask).toBeDisabled()
      s.resolve(AskEdit, EditAskBannerMessage.Failed({ message: 'You can ask again from 2026-12-31 09:00 UTC.' }))
        .expect(Locator.attr('data-edit-ask-error'))
        .toHaveText('You can ask again from 2026-12-31 09:00 UTC.')
        .expect(ask)
        .toHaveText('Ask to edit')
      s.click(ask)
      s.resolve(AskEdit, EditAskBannerMessage.Asked())
        .expect(line)
        .toHaveAttribute('data-edit-ask', 'asked')
        .expect(wide)
        .toHaveText(askedWords.wide)
        .expect(narrow)
        .toHaveText(askedWords.narrow)
        .expect(ask)
        .toBeAbsent()
        .expect(Locator.attr('data-edit-ask-error'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a person who may edit the cards, or a server that enforces no rights, reads the plain View only', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EditAskBannerNoDeps, {})
      s.resolve(LoadLookOnly, EditAskBannerMessage.Loaded({ lookOnly: false }))
        .expect(line)
        .toHaveText('View only')
        .expect(line)
        .toHaveAttribute('data-edit-ask', 'none')
        .expect(ask)
        .toBeAbsent()
    }),
  )

  it('stands in the core reader’s line only for a person who may only look, drawn by the members plugin’s own island', () => {
    assert.deepInclude(editAskBanner, {
      slot: 'thread.composer',
      replace: 'core:reader',
      when: [{ param: 'reader', equals: 'view' }],
      source: { _tag: 'Island', module: '@notrecode/members/ui/edit-ask-banner' },
    })
  })
})
