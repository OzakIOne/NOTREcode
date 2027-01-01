import { assert, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { desktop, platform, seeVisible } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Created, Started, form, invoke, meta, openQuestionCard, waitText } from './fixtures/question-card-session.ts'

/**
 * Repro (task 271pca38): pasting into a question's own answer. What lands in the answer's text and its tray is logged
 * and pictured; no assertion yet, so the current behaviour is the evidence.
 */

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** Pastes one file (a picture, or a text file of the given size) into the answer's own editor, as a real paste does. */
const pasteInto = (page: Page, selector: string, file: { readonly name: string; readonly type: string; readonly base64: string }) =>
  Effect.promise(() =>
    page.evaluate(
      ({ selector, file }) => {
        const target = document.querySelector<HTMLElement>(selector)
        if (target === null) throw new Error(`no paste target ${selector}`)
        const transfer = new DataTransfer()
        const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0))
        transfer.items.add(new File([bytes], file.name, { type: file.type }))
        target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
      },
      { selector, file },
    ),
  )

const facts = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.evaluate(
      ({ selector }) => {
        const card = document.querySelector<HTMLElement>(selector)
        const editor = document.querySelector<HTMLElement>('[data-question-own-answer]')
        return {
          card: card === null ? 'missing' : 'there',
          images: card === null ? -1 : card.querySelectorAll('img').length,
          editorLength: editor?.textContent?.length ?? -1,
          fileCardText: card === null ? '' : (card.textContent ?? '').slice(0, 4000),
        }
      },
      { selector },
    ),
  )

it.layer(platform, { excludeTestServices: true })(it => {
  it.effect(
    'question answer: a pasted picture and a pasted long text, as a person pastes them',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { open, paths } = yield* openQuestionCard()
        yield* fs.makeDirectory(path.join(paths.artifacts, 'question-paste'), { recursive: true })
        const page: Page = yield* open(desktop)
        const server = yield* meta(page, 'notrecode-server')
        const token = yield* meta(page, 'notrecode-token')
        const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
        const asking = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'ask long' }))).id
        yield* call('messages.send', { thread: asking, parts: [{ _tag: 'Text', text: 'ask long' }] })
        yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: asking, agent: 'claude-code' }))
        yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(asking)}`, { timeout: 120_000 }))
        yield* seeVisible(page, form, 45_000)
        yield* waitText(page, `${form} [data-question-status]`, '0 of 2 answered')
        const card = '[data-question-composer]'
        yield* pasteInto(page, '[data-question-own-answer]', { name: 'shot.png', type: 'image/png', base64: png })
        const afterImage = yield* facts(page, card)
        yield* Effect.logInfo(`paste picture: ${JSON.stringify(afterImage)}`)
        // A later frame: the upload ends, the tile leaves "Uploading…" and the picture is a finished tile (not stuck).
        yield* Effect.promise(() =>
          page.waitForFunction(
            sel => !(document.querySelector(sel)?.textContent ?? '').includes('Uploading'),
            card,
            { timeout: 30_000 },
          ),
        )
        const doneImage = yield* facts(page, card)
        yield* Effect.logInfo(`paste picture done: ${JSON.stringify(doneImage)}`)
        assert.isFalse(doneImage.fileCardText.includes('Uploading'), 'the picture leaves Uploading')
        assert.isFalse(doneImage.fileCardText.includes('Preparing'), 'the picture is prepared')
        yield* paths.shoot(page, 'question-paste/answer-after-picture.png')
        const long = 'line of pasted text\n'.repeat(6000)
        yield* Effect.promise(() =>
          page.evaluate(
            ({ text }) => {
              const target = document.querySelector<HTMLElement>('[data-question-own-answer]')
              if (target === null) throw new Error('no answer editor')
              const transfer = new DataTransfer()
              transfer.setData('text/plain', text)
              target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
            },
            { text: long },
          ),
        )
        const afterText = yield* facts(page, card)
        yield* Effect.logInfo(`paste long text: ${JSON.stringify(afterText)}`)
        // As in the chat composer: a long paste becomes a text file the answer holds, not 120,000 characters in its field.
        assert.isBelow(afterText.editorLength, 1000, 'the long paste stays out of the answer field')
        assert.include(afterText.fileCardText, 'Pasted text', 'the long paste shows as a text file in the card')
        yield* paths.shoot(page, 'question-paste/answer-after-long-text.png')
      }),
    180_000,
  )
})
