// @vitest-environment happy-dom
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { Draft, filesView } from '@notrecode/threads/web/answer-files'
import { appeared } from '@notrecode/web-testing/appeared'

const chart = { name: 'chart.png', mediaType: 'image/png', size: 4096, dataUrl: 'data:image/png;base64,AA==' }
const empty: Draft = { selected: [], custom: '', notice: 'Not attached: late.log.' }

/** An answer that gets its first file, or loses its last one, at the press of a test's own button. */
const Host = Html.component({ name: 'AnswerFilesHost', model: Draft, message: Schema.Literals(['Pressed', 'Turned']) }).make({
  init: $ => $.set(empty),
  update: ($, message) => (message === 'Pressed' ? undefined : $.set({ ...$.model, previews: $.model.previews?.length ? [] : [chart] })),
  view: (h, draft) =>
    h.div.children(
      h.button.attr('id', 'turn').on('click', 'Turned'),
      filesView(h, draft, () => 'Pressed', '', false, 'q-1'),
    ),
})

const pressed = (element: Element, selector: string) =>
  Effect.gen(function* () {
    const found = yield* appeared(element, selector)
    if (!(found instanceof HTMLElement)) return yield* Effect.die(`nothing to press at ${selector}`)
    found.click()
  })

describe("an answer's files", () => {
  it.live('"Attach files" keeps the focus, and the notice stays the same line, when the first file comes and when the last one goes', () =>
    Effect.gen(function* () {
      const element = document.createElement('div')
      document.body.append(element)
      yield* Effect.addFinalizer(() => Effect.sync(() => element.remove()))
      yield* BrowserHost.mountEffect(Host, {}, element, { head: false })
      const attach = yield* appeared(element, 'button', 'Attach files')
      const notice = yield* appeared(element, '[role="alert"]')
      if (!(attach instanceof HTMLElement)) return yield* Effect.die('no button to attach files')
      attach.focus()

      yield* pressed(element, '#turn')
      yield* appeared(element, '[data-part="pending-file"]')
      assert.strictEqual(document.activeElement, attach)
      assert.strictEqual(element.querySelector('[role="alert"]'), notice)

      yield* pressed(element, '#turn')
      yield* appeared(element, '[hidden]')
      assert.strictEqual(document.activeElement, attach)
      assert.strictEqual(element.querySelector('[role="alert"]'), notice)
    }),
  )
})
