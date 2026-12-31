// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Body } from '@notrecode/docklayout/ui/body'
import { IslandEvents } from '@notrecode/web-plugin'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { pageCommandId } from '@notrecode/web-plugin/palette-command'
import { DragRows } from '@notrecode/web-plugin/row-drag'
import { Effect, Schema } from 'effect'
import type { ShellBodyRequirements } from '../src/web/shell/shell-layout.ts'
import { StatusItems } from '../src/web/shell/status-items.ts'
import { StatusItemsEvents, StatusItemsView } from '../src/web/shell/status-items-view.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell, commandMessages, shellRegistry, until } from './fixtures/shell-root.ts'

/**
 * The status bar's items as declared data a person arranges (owner round 35, r35-img7): every item a plugin puts in
 * `statusbar.items` is drawn in its own draggable box, in the order `web.regions` says; a drag moves one before another
 * (`page.status.move`), the items popover lists every item with an eye to take it off or add it back (`page.status.hide`),
 * and an item offered hidden (`hiddenByDefault`, a host reading that costs machine time) stays off the bar until a
 * person adds it. The popover stays open while a person changes things and resets the bar to its defaults.
 */

const DemoMessage = UiSchema.TaggedEnum({ Drew: {} })

const demoBody = (text: string): Body<ShellBodyRequirements> => ({
  component: Html.component({ name: 'Demo', model: Schema.Null, message: DemoMessage, events: IslandEvents }).make({
    init: () => null,
    update: { Drew: $ => $ },
    view: h => h.span.attr('data-demo', '').children(text),
  }),
  events: IslandEvents,
})

const drawn = (root: Element) =>
  [...root.querySelectorAll('[data-ui-region="statusbar.items"] > [data-ui-item]')].map(item => item.getAttribute('data-ui-item'))

const listed = (root: Element) => [...root.querySelectorAll('[data-status-items-row]')].map(row => row.getAttribute('data-status-items-row'))

const booted = () =>
  Effect.gen(function* () {
    const registry = shellRegistry()
    registry.registerSlotItem({
      slot: 'statusbar.items',
      id: 'demo.alpha',
      title: 'Alpha',
      icon: iconMasks.bell,
      body: () => Promise.resolve(demoBody('Alpha')),
    })
    registry.registerSlotItem({ slot: 'statusbar.items', id: 'demo.beta', title: 'Beta', body: () => Promise.resolve(demoBody('Beta')) })
    registry.registerSlotItem({
      slot: 'statusbar.items',
      id: 'demo.cpu',
      title: 'CPU',
      hiddenByDefault: true,
      body: () => Promise.resolve(demoBody('CPU 12%')),
    })
    const page = yield* bootShell({ registry })
    yield* appeared(page.element, '[data-ui-item="demo.beta"] [data-demo]', 'Beta')

    return page
  })

const open = (page: { readonly element: Element }) =>
  Effect.gen(function* () {
    const button = yield* appeared(page.element, '#status-items-menu')
    if (!(button instanceof HTMLElement)) return yield* Effect.die('the status bar has no items button')
    button.click()
    yield* appeared(page.element, '[data-status-items]')
  })

const eye = (page: { readonly element: Element }, id: string) =>
  Effect.gen(function* () {
    const button = yield* appeared(page.element, `[data-status-items-eye="${id}"]`)
    if (!(button instanceof HTMLElement)) return yield* Effect.die(`no eye for ${id}`)

    return button
  })

const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe("the status bar's items", () => {
  it.effect('draws each item in a draggable box, and leaves an item offered hidden off the bar', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      assert.deepStrictEqual(drawn(page.element), ['demo.alpha', 'demo.beta'])
      const box = page.element.querySelector('[data-ui-region="statusbar.items"] > [data-ui-item="demo.alpha"]')
      assert.strictEqual(box?.getAttribute('draggable'), 'true', 'an item drags')
      assert.isNotNull(page.element.querySelector('#status-items-menu'), 'the bar ends with its items button')
      assert.strictEqual(page.element.querySelector('#status-items-menu')?.getAttribute('aria-haspopup'), 'dialog')
    }).pipe(Effect.scoped),
  )

  it.effect('moves an item before another, and writes the whole list, hidden items included, to web.regions', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      for (const message of commandMessages('status.move', page.model(), { item: 'demo.beta', before: 'demo.alpha' })) page.root.send(message)
      yield* until(page.element, () => drawn(page.element)[0] === 'demo.beta')
      assert.deepStrictEqual(drawn(page.element), ['demo.beta', 'demo.alpha'])
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot]?.order, ['demo.beta', 'demo.alpha', 'demo.cpu'])
      // To the end.
      for (const message of commandMessages('status.move', page.model(), { item: 'demo.beta' })) page.root.send(message)
      yield* until(page.element, () => drawn(page.element)[0] === 'demo.alpha')
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot]?.order, ['demo.alpha', 'demo.cpu', 'demo.beta'])
    }).pipe(Effect.scoped),
  )

  it.effect('the popover lists every item, hidden ones included, with an icon and an eye that is pressed while it shows', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      yield* open(page)
      yield* appeared(page.element, '[data-status-items-row="demo.cpu"]')
      assert.strictEqual(page.element.querySelector('[data-status-items]')?.getAttribute('aria-label'), 'Status bar items')
      assert.deepStrictEqual(listed(page.element), ['demo.alpha', 'demo.beta', 'demo.cpu'])
      for (const id of ['demo.alpha', 'demo.beta', 'demo.cpu']) {
        const row = page.element.querySelector(`[data-status-items-row="${id}"]`)
        const shown = id !== 'demo.cpu'
        assert.strictEqual(row?.getAttribute('data-hidden'), String(!shown), `${id} says whether it is hidden`)
        const icon = row?.querySelector('[data-status-items-icon]')
        assert.isNotNull(icon, `${id} draws an icon`)
        const mask = icon?.getAttribute('class') ?? ''
        assert.isTrue(mask.includes(id === 'demo.alpha' ? iconMasks.bell : iconMasks.gauge), `${id} draws its own glyph or the gauge`)
        const button = row?.querySelector(`[data-status-items-eye="${id}"]`)
        assert.strictEqual(button?.getAttribute('aria-pressed'), String(shown), `${id}'s eye is pressed while it shows`)
        assert.match(button?.getAttribute('aria-label') ?? '', /^Show .+ on the status bar$/u)
        assert.strictEqual(button?.getAttribute('data-tip'), shown ? 'Hide' : 'Show')
      }
    }).pipe(Effect.scoped),
  )

  it.effect('an eye hides its item and the popover stays open, the eye unpressed and the row in its place', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      yield* open(page)
      const before = listed(page.element)
      const target = yield* eye(page, 'demo.alpha')
      target.click()
      yield* until(page.element, () => page.element.querySelector('[data-status-items-eye="demo.alpha"]')?.getAttribute('aria-pressed') === 'false')
      assert.isNotNull(page.element.querySelector('[data-status-items]'), 'the popover stays open')
      assert.deepStrictEqual(listed(page.element), before, 'the hidden row keeps its place')
      assert.strictEqual(page.element.querySelector('[data-status-items-row="demo.alpha"]')?.getAttribute('data-hidden'), 'true')
      assert.deepStrictEqual(drawn(page.element), ['demo.beta'])
    }).pipe(Effect.scoped),
  )

  it.effect('Alt+ArrowDown moves the item one place, keeps the focus on its eye, and writes hidden items in the order', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      yield* open(page)
      const target = yield* eye(page, 'demo.alpha')
      target.focus()
      const event = press(target, 'ArrowDown', { altKey: true })
      assert.isTrue(event.defaultPrevented, 'the page keeps no default for Alt+ArrowDown')
      yield* until(page.element, () => listed(page.element)[0] === 'demo.beta')
      assert.deepStrictEqual(listed(page.element), ['demo.beta', 'demo.alpha', 'demo.cpu'])
      assert.deepStrictEqual(page.model().regionLayout[StatusItems.slot]?.order, ['demo.beta', 'demo.alpha', 'demo.cpu'])
      assert.deepStrictEqual(drawn(page.element), ['demo.beta', 'demo.alpha'])
      yield* appeared(page.element, '[data-status-items-eye="demo.alpha"]:focus')
      const active = document.activeElement
      assert.isTrue(active instanceof HTMLElement)
      if (active instanceof HTMLElement) assert.strictEqual(active.getAttribute('data-status-items-eye'), 'demo.alpha')
      assert.strictEqual(page.element.querySelector('[data-status-items] [aria-live="polite"]')?.textContent, 'Alpha, 2 of 3')
    }).pipe(Effect.scoped),
  )

  it.effect('hiding then showing an item puts it back at its old place on the bar', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      for (const message of commandMessages('status.move', page.model(), { item: 'demo.beta', before: 'demo.alpha' })) page.root.send(message)
      yield* until(page.element, () => drawn(page.element)[0] === 'demo.beta')
      yield* open(page)
      const target = yield* eye(page, 'demo.beta')
      target.click()
      yield* until(page.element, () => page.element.querySelector('[data-status-items-eye="demo.beta"]')?.getAttribute('aria-pressed') === 'false')
      assert.deepStrictEqual(drawn(page.element), ['demo.alpha'])
      const again = yield* eye(page, 'demo.beta')
      again.click()
      yield* until(page.element, () => page.element.querySelector('[data-status-items-eye="demo.beta"]')?.getAttribute('aria-pressed') === 'true')
      assert.deepStrictEqual(drawn(page.element), ['demo.beta', 'demo.alpha'])
      assert.deepStrictEqual(listed(page.element), ['demo.beta', 'demo.alpha', 'demo.cpu'])
    }).pipe(Effect.scoped),
  )

  it.effect('Reset to default puts the entry away and disables itself', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      yield* open(page)
      const reset = yield* appeared(page.element, '[data-status-reset]')
      assert.isTrue(reset instanceof HTMLButtonElement)
      if (reset instanceof HTMLButtonElement) assert.isTrue(reset.disabled, 'nothing to reset at the default')
      const hidden = yield* eye(page, 'demo.alpha')
      hidden.click()
      yield* until(page.element, () => page.model().regionLayout[StatusItems.slot] !== undefined)
      yield* until(page.element, () => {
        const button = page.element.querySelector('[data-status-reset]')
        return button instanceof HTMLButtonElement && !button.disabled
      })
      const changed = yield* appeared(page.element, '[data-status-reset]')
      if (!(changed instanceof HTMLButtonElement)) return yield* Effect.die('no Reset to default button')
      changed.click()
      yield* until(page.element, () => page.model().regionLayout[StatusItems.slot] === undefined)
      yield* until(page.element, () => {
        const button = page.element.querySelector('[data-status-reset]')
        return button instanceof HTMLButtonElement && button.disabled
      })
      assert.isNotNull(page.element.querySelector('[data-status-items]'), 'the popover stays open after a reset')
      assert.deepStrictEqual(drawn(page.element), ['demo.alpha', 'demo.beta'])
    }).pipe(Effect.scoped),
  )

  it.effect('Escape closes the popover, and pressing the button while open closes it and keeps it closed', () =>
    Effect.gen(function* () {
      const page = yield* booted()
      yield* open(page)
      const focused = yield* eye(page, 'demo.alpha')
      focused.focus()
      press(focused, 'Escape')
      yield* until(page.element, () => page.element.querySelector('[data-status-items]') === null)
      yield* open(page)
      const button = yield* appeared(page.element, '#status-items-menu')
      if (!(button instanceof HTMLElement)) return yield* Effect.die('the status bar has no items button')
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0 }))
      button.click()
      yield* until(page.element, () => page.element.querySelector('[data-status-items]') === null)
      yield* Effect.promise(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
      assert.isFalse(page.model().statusMenu, 'the press on the button leaves the popover closed')
      assert.isNull(page.element.querySelector('[data-status-items]'))
    }).pipe(Effect.scoped),
  )

  it.effect('a drop emits status.move with the id that follows the item at its new place', () =>
    Effect.gen(function* () {
      const item = (id: string, title: string) => ({ id, title, icon: iconMasks.gauge, plugin: 'demo' })
      const s = yield* HtmlScene.make(StatusItemsView, {
        anchor: 'status-items-menu',
        items: [item('demo.alpha', 'Alpha'), item('demo.beta', 'Beta'), item('demo.cpu', 'CPU')],
      })
      s.mounted(DragRows, { _tag: 'Over', id: 'demo.beta', index: 0 })
      s.expect(Locator.attr('data-status-items-row', 'demo.beta')).toHaveAttribute('data-dragging', '')
      s.expect(Locator.attr('data-status-items-row', 'demo.alpha')).toHaveAttribute('data-drop-edge', 'before')
      s.mounted(DragRows, { _tag: 'Drop', id: 'demo.beta', index: 0 }).emitted(
        StatusItemsEvents.Ran({ command: { id: pageCommandId('status.move'), input: { item: 'demo.beta', before: 'demo.alpha' } } }),
      )
    }).pipe(Effect.scoped),
  )
})
