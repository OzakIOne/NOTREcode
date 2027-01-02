import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { emptyCloudDraft } from '../src/cloud-draft.ts'
import { CloudSheetDialogNoDeps, CloudSheetMessage, CopyPrompt } from '../src/cloud-sheet.ts'

const claudeSheet = {
  id: 'thread-cloud',
  anchor: 'thread-start-host',
  provider: 'claude' as const,
  path: '/srv/app',
  message: 'Check the release notes',
  draft: emptyCloudDraft,
  operations: { places: 'cloud.places', start: 'cloud.start', add: 'cloud.add', check: 'cloud.check' },
}

describe('the Claude Code cloud sheet', () => {
  it.effect('step 1 is a button that copies the message and opens claude.ai/code: a press sends CopyPrompt', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(CloudSheetDialogNoDeps, claudeSheet)
      scene.expect(Locator.attr('data-cloud-copy', '')).toExist()
      scene.expect(Locator.text('1. Copy message and open claude.ai/code', { exact: true })).toExist()
      scene.expect(Locator.text('2. Paste the session link', { exact: true })).toExist()
      scene.click(Locator.attr('data-cloud-copy', '')).resolve(CopyPrompt, CloudSheetMessage.CopiedPrompt({ ok: true }))
    }),
  )

  it.effect('after the copy the button reads Copied; an edit of the message makes it say Copy again', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(CloudSheetDialogNoDeps, claudeSheet)
      scene.click(Locator.attr('data-cloud-copy', '')).resolve(CopyPrompt, CloudSheetMessage.CopiedPrompt({ ok: true }))
      scene.expect(Locator.attr('data-cloud-copied', 'yes')).toExist()
      scene.expect(Locator.text('Copied', { exact: true })).toExist()
      scene.fire(Locator.attr('data-cloud-message', ''), 'input', { value: 'Check the release notes again' })
      scene.expect(Locator.attr('data-cloud-copied', 'no')).toExist()
      scene.expect(Locator.text('1. Copy message and open claude.ai/code', { exact: true })).toExist()
    }),
  )

  it.effect('a copy that finds no clipboard says to copy the message by hand, and the button still says Copy', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(CloudSheetDialogNoDeps, claudeSheet)
      scene.click(Locator.attr('data-cloud-copy', '')).resolve(CopyPrompt, CloudSheetMessage.CopiedPrompt({ ok: false }))
      scene.expect(Locator.attr('data-cloud-copy-hint', '')).toHaveText('Select the message and copy it by hand')
      scene.expect(Locator.text('1. Copy message and open claude.ai/code', { exact: true })).toExist()
    }),
  )
})
