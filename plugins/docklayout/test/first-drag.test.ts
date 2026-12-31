// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { IslandParams } from '@notrecode/web-plugin'
import { Deferred, Effect } from 'effect'
import { documentVersion, emptyLayout, Layouts } from '@notrecode/runtime-contracts/layout'
import { createRegistry } from '../src/ui/body.ts'
import type { LayoutMessage } from '../src/ui/model.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { mounted, registerDemoKinds } from './ui-host.ts'

/**
 * A page's first drag, let go before the code that reads the drop target has loaded. The moves wait for that code, so
 * the release has to wait behind them: the root's own `mouseup` once ended the press first, and the drop did nothing.
 * This file keeps one drag only, since the code stays loaded after it.
 */

const pointer = (type: string, at: { readonly x: number; readonly y: number }, buttons: number) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 0, buttons, pointerType: 'mouse' })
const mouseUp = (at: { readonly x: number; readonly y: number }) =>
  new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 0 })

/** Resolves when the page starts to listen for `type`: the gesture's listeners attach after the press is drawn. */
const listens = (type: string, page: EventTarget = window) =>
  Effect.gen(function* () {
    const heard = yield* Deferred.make<void>()
    const add = page.addEventListener
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        page.addEventListener = (...args: Parameters<typeof add>) => {
          add.apply(page, args)
          if (args[0] === type) Deferred.doneUnsafe(heard, Effect.void)
        }
      }),
      () =>
        Effect.sync(() => {
          page.addEventListener = add
        }),
    )

    // The wait ends inside the page's own call, so it steps out of it before the test goes on.
    return Effect.andThen(Deferred.await(heard), Effect.yieldNow)
  })

const drawn = (heard: (message: LayoutMessage) => void = () => undefined) =>
  Effect.gen(function* () {
    const registry = createRegistry<IslandParams>()
    registerDemoKinds(registry)
    const docked = Layouts.openPanel(emptyLayout, { kind: 'notes', to: { _tag: 'Dock', side: 'left', index: 0 } })
    const layout = Layouts.openPanel(docked, { kind: 'thread', params: { threadId: 't1' }, title: 'One', to: { _tag: 'Root', edge: 'right' } })
    const element = yield* mounted({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) }, heard)
    const tab = yield* appeared(element, '[data-wb-center] [data-wb-tab]')

    return { element, tab }
  })

describe('the first drag of a page', () => {
  it.effect('a press let go before the page listens for the gesture still ends', () =>
    Effect.gen(function* () {
      const heard: Array<string> = []
      const { element, tab } = yield* drawn(message => heard.push(message._tag))
      tab.dispatchEvent(pointer('pointerdown', { x: 100, y: 10 }, 1))
      tab.dispatchEvent(mouseUp({ x: 100, y: 10 }))
      yield* appeared(element, '[data-wb-root][data-gesture="idle"]')
      assert.deepStrictEqual(
        heard.filter(tag => tag === 'PressedTab' || tag === 'PointerReleased'),
        ['PressedTab', 'PointerReleased'],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('a tab let go over the rail at once is docked there', () =>
    Effect.gen(function* () {
      const heard: Array<string> = []
      const { element, tab } = yield* drawn(message => heard.push(message._tag))
      const rail = yield* appeared(element, '[data-wb-rail="left"]')
      const id = tab.getAttribute('data-wb-tab')
      // happy-dom lays nothing out, so the test says what is under the pointer.
      const under = document.elementFromPoint
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          document.elementFromPoint = () => rail
        }),
        () =>
          Effect.sync(() => {
            document.elementFromPoint = under
          }),
      )
      // The mouse's release is among the last of the gesture's listeners, after the moves.
      const listening = yield* listens('mouseup')
      tab.dispatchEvent(pointer('pointerdown', { x: 100, y: 10 }, 1))
      yield* listening
      tab.dispatchEvent(pointer('pointermove', { x: 140, y: 40 }, 1))
      rail.dispatchEvent(pointer('pointermove', { x: 20, y: 200 }, 1))
      rail.dispatchEvent(pointer('pointerup', { x: 20, y: 200 }, 0))
      rail.dispatchEvent(mouseUp({ x: 20, y: 200 }))
      yield* appeared(element, `[data-wb-rail="left"] [data-wb-rail-item="${id}"]`)
      assert.isBelow(heard.lastIndexOf('PointerMoved'), heard.indexOf('PointerReleased'), 'the release waits behind the moves')
    }).pipe(Effect.scoped),
  )
})
