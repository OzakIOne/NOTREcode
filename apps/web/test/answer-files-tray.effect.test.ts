// @vitest-environment happy-dom
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { Draft, filesView } from '@notrecode/threads/web/answer-files'
import { composerChannels } from '@notrecode/threads/web/composer-facts'
import { ComposerTray } from '@notrecode/threads/web/composer-tray-component'
import { appeared } from '@notrecode/web-testing/appeared'

/**
 * Owner 2027-01-02 (ask ns1v9gaw): "UX sucks when uploading somth in an annotation ... cant we just make it like the chat
 * composer??" The annotation box draws its files with `filesView`'s `tray` layout: the same tiles, in the same state, as
 * the chat composer's tray draws for the same file, and no second "Uploading…" line.
 */

const shot = new File([new Uint8Array(2048)], 'shot.png', { type: 'image/png' })
const notes = new File(['retry count = 3'], 'notes.txt', { type: 'text/plain' })

const Box = Html.component({ name: 'AnnotationTrayHost', model: Draft, message: Schema.Literal('Pressed') }).make({
  init: $ => $.set({ selected: [], custom: '', arriving: [shot, notes] }),
  update: $ => $.evolve({}),
  view: (h, draft) => h.div.children(filesView(h, draft, () => 'Pressed', '', false, 'annotation-t1', 'tray')),
})

/** A fresh element in the page, taken out when the test ends. */
const place = Effect.gen(function* () {
  const element = document.createElement('div')
  document.body.append(element)
  yield* Effect.addFinalizer(() => Effect.sync(() => element.remove()))

  return element
})

/** A tile's markup without what differs by mount alone: the scope in its ids and the address a file is drawn from. */
const shape = (element: Element) => element.outerHTML.replaceAll('--annotation-t1', '').replaceAll(/ src="[^"]*"/g, '')

describe("the annotation box's files", () => {
  it.live("are the chat composer's tray: the same tiles in the same state, and no line of their own", () =>
    Effect.gen(function* () {
      composerChannels.of('p-same').publish({
        ...composerChannels.of('p-same').current(),
        threadId: 't1',
        preparing: 1,
        arriving: [
          { read: 0, file: shot },
          { read: 0, file: notes },
        ],
      })
      const composer = yield* place
      yield* BrowserHost.mountEffect(ComposerTray, { panel: 'p-same' }, composer, { head: false })
      const box = yield* place
      yield* BrowserHost.mountEffect(Box, {}, box, { head: false })
      const theirs = yield* appeared(composer, '#attachment-tray:not([hidden])')
      const ours = yield* appeared(box, '#attachment-tray--annotation-t1')
      yield* appeared(ours, '[data-image-number="1"] [data-part="file-state"]', 'Preparing')
      yield* appeared(ours, '[data-part="file-meta"]', 'Preparing… · 15 B')
      assert.strictEqual(shape(ours), shape(theirs))
      assert.isNull(box.querySelector('[role="status"]'), 'each tile says it is not ready: no "Uploading…" line for the box')
      assert.notInclude(
        [...box.querySelectorAll('button')].map(button => button.textContent),
        'Attach files',
        'the box draws its own attach control',
      )
    }),
  )
})
