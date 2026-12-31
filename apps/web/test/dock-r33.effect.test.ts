// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout'
import { Effect } from 'effect'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell, until } from './fixtures/shell-root.ts'

/** Owner round 33: the dock's chrome in the shell (the right-panel toggle, status chips that open panels). */

const booted = bootShell()

describe('the shell dock chrome (owner round 33)', () => {
  it.effect('draws no right-panel toggle while nothing is docked on the right, and draws it once something is', () =>
    Effect.gen(function* () {
      const page = yield* booted
      yield* appeared(page.element, '#thread-menu')
      assert.isNull(page.element.querySelector('#right-panel-toggle'), 'an empty right dock offers a toggle that does nothing')
      page.root.send(
        ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'usage', params: {}, to: { _tag: 'Dock', side: 'right', index: 0 } }) }),
      )
      yield* until(page.element, () => page.element.querySelector('#right-panel-toggle') !== null)
    }).pipe(Effect.scoped),
  )

  it.effect('names the toggle after the right sidebar only: a split or a floating window on the right is not docked there', () =>
    Effect.gen(function* () {
      const page = yield* booted
      yield* appeared(page.element, '#thread-menu')
      // A Usage tab split off to the right of the thread: the main area's, not the right sidebar's (owner round 33 #8).
      page.root.send(ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'usage', params: {}, to: { _tag: 'Root', edge: 'right' } }) }))
      yield* until(page.element, () => page.element.querySelector('[data-wb-tab]') !== null && Object.keys(page.model().panels.layout.panels).length > 2)
      assert.isNull(page.element.querySelector('#right-panel-toggle'), 'a split on the right counted as docked on the right')
      page.root.send(
        ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'traces', params: {}, to: { _tag: 'Dock', side: 'right', index: 0 } }) }),
      )
      const toggle = yield* appeared(page.element, '#right-panel-toggle')
      assert.strictEqual(toggle.getAttribute('aria-label'), 'Hide the right sidebar')
    }).pipe(Effect.scoped),
  )
})
