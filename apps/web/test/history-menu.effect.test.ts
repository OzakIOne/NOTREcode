// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell, until } from './fixtures/shell-root.ts'

/**
 * The history list beside Back and Forward (DSH's GUI history dropdown): a small chevron next to the two arrows opens the
 * places this page visited, newest first, and a pick goes back to one. The list is the page's own navigation history —
 * the entries the arrows walk (`history.back` and `history.forward` step the browser, `shell-subscriptions.ts` writes a
 * place as an entry) — so nothing here invents a second record of where the person was.
 */

/** The rows of the open list, as a person reads them, top first. */
const listed = (root: Element) => [...root.querySelectorAll('[data-history-menu-item]')].map(row => row.textContent ?? '')

/** The row a person would press, by its words. */
const rowSaying = (root: Element, label: string) => [...root.querySelectorAll<HTMLElement>('[data-history-menu-item]')].find(row => row.textContent === label)

/** Resolves once `holds` does, on the Model itself: a visit lands on a subscription, not on a change the page draws. */
const settled = (holds: () => boolean) => Effect.yieldNow.pipe(Effect.repeat({ until: holds }))

/** The browser lands on `search`, as following a link or an arrow does: the address bar moves, then the page hears it. */
const browserLandsOn = (search: string) => {
  globalThis.history.pushState(null, '', `?${search}`)
  globalThis.dispatchEvent(new PopStateEvent('popstate'))
}

/** The titles the thread list keeps current (`threads.watch`), so a place is listed by the thread's name. */
const titles = [
  { threadId: 't1', title: 'First thread' },
  { threadId: 't2', title: 'Second thread' },
]

describe('the history list beside Back and Forward', () => {
  it.effect('lists the places visited, newest first, and a pick goes back to one', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      page.root.send(ShellMessage.ReceivedThreadTitles({ threads: titles }))

      // A control of its own beside the arrows, not a glyph: a button is a Tab stop, and it names the menu it opens.
      const trigger = yield* appeared(page.element, '#history-menu')
      assert.strictEqual(trigger.tagName, 'BUTTON', 'the chevron is a button, so the keyboard reaches it')
      assert.strictEqual(trigger.getAttribute('aria-haspopup'), 'menu')
      assert.strictEqual(trigger.getAttribute('aria-expanded'), 'false')

      // The press opens the list: it starts at the place the page stands on, the new-thread page it booted on.
      if (!(trigger instanceof HTMLElement)) return
      trigger.click()
      yield* appeared(page.element, '[data-history-menu-item]')
      assert.strictEqual(page.element.querySelector('#history-menu')?.getAttribute('aria-expanded'), 'true')
      assert.deepStrictEqual(listed(page.element), ['New thread'])
      assert.strictEqual(page.element.querySelector('[data-history-menu-item]')?.getAttribute('aria-current'), 'true')

      // Two places walked in that order: the list is the visit order, newest first, and it reads as the walk goes on.
      browserLandsOn('thread=t1')
      yield* until(page.element, () => listed(page.element).length === 2)
      assert.deepStrictEqual(listed(page.element), ['First thread', 'New thread'])
      browserLandsOn('thread=t2')
      yield* until(page.element, () => listed(page.element)[0] === 'Second thread')
      assert.deepStrictEqual(listed(page.element), ['Second thread', 'First thread', 'New thread'])
      assert.include(page.model().history[1]?.search ?? '', 'thread=t1', "each row keeps the entry's own address")

      // A pick goes there: the place shown is the one pressed, the list closes, and the walk carries on from it.
      const first = rowSaying(page.element, 'First thread')
      assert.isDefined(first, 'the earlier place is a row')
      first?.click()
      yield* settled(() => page.model().history.length === 4)
      assert.strictEqual(ShellRead.placeOf(page.model()).thread, 't1', 'the page shows the place the row named')
      assert.isFalse(page.model().historyMenu, 'a pick closes the list')
      assert.strictEqual(page.element.querySelector('#history-menu')?.getAttribute('aria-expanded'), 'false')
      assert.deepStrictEqual(
        page.model().history.map(visit => visit.label),
        ['First thread', 'Second thread', 'First thread', 'New thread'],
      )
    }).pipe(Effect.scoped),
  )
})
