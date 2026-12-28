import { assert, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, liveTimeout, openSession, platform, press, seeText } from '@notrecode/web-plugin/testing'

/** `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/thread-room/`. */
const artifacts = `${import.meta.dirname}/../artifacts`

const turnsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ text: [`Answer ${String(i)}. ${'Review the measurements for the next release. '.repeat(i < 18 ? 9 : 1)}`] }))

const send = Effect.fn('send turns')(function* (page: Page, from: number, to: number) {
  for (let i = from; i < to; i++) {
    yield* fill(page, '#message-draft', `Review round ${String(i)}`)
    yield* press(page, '#message-draft', 'Enter')
    yield* seeText(page, '#messages', `Answer ${String(i)}.`)
  }
})

/** Where the thread's parts stand once the page has drawn the new size. `null` is a part that is not drawn. */
const measure = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const box = (selector: string) => {
        const node = document.querySelector(selector)
        const rect = node?.getBoundingClientRect()
        return rect === undefined || rect.width === 0 || rect.height === 0
          ? null
          : { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }
      }
      const scroll = box('[data-part="thread-scroll"]')
      const seen = [...document.querySelectorAll('#messages p')].some(node => {
        const rect = node.getBoundingClientRect()
        return scroll !== null && node.textContent.includes('Review the measurements') && rect.bottom > scroll.top && rect.top < scroll.bottom
      })
      const marks = document.querySelectorAll('[data-part="turn-rail"] [data-turn-mark]').length
      return {
        height: innerHeight,
        scroll,
        seen,
        marks,
        messages: box('#messages'),
        composer: box('[data-part="composer-card"]'),
        rail: box('[data-part="turn-rail"]'),
      }
    }),
  )

/** What is wrong with a layout, in words; empty when the conversation has its room. */
const faults = (at: Effect.Success<ReturnType<typeof measure>>, width: number): ReadonlyArray<string> => [
  ...(at.seen ? [] : ['no message in view']),
  ...(at.messages !== null && at.messages.width >= width ? [] : [`messages ${String(at.messages?.width)} px wide`]),
  ...(at.composer !== null && at.composer.width >= width ? [] : [`composer ${String(at.composer?.width)} px wide`]),
  ...(at.composer !== null && at.composer.top >= 0 && at.composer.bottom <= at.height ? [] : [`composer ends at ${String(at.composer?.bottom)}`]),
  // Beside the messages, never above them: a rail in the column's flow moves the messages down by a line per turn.
  ...(at.rail === null || (at.rail.bottom <= at.height && at.scroll !== null && at.scroll.top < at.rail.bottom)
    ? []
    : [`rail ${String(at.rail.height)} px tall pushes the messages`]),
]

it.layer(platform, { excludeTestServices: true })(it => {
  it.effect(
    'however many turns a thread has, its messages and composer stay in the window beside an open sidebar',
    () =>
      Effect.gen(function* () {
        const { open, paths } = yield* openSession(JSON.stringify(turnsOf(60)), { artifacts })
        const page = yield* open({ name: 'desktop', width: 1280, height: 720 })
        yield* send(page, 0, 18)
        const dock = page.locator('[data-wb-dock="left"]')
        // The owner's sidebar: 527 px, 528 by the splitter's keys. A drag this fast can end before the layout listens for it.
        const splitter = '[data-wb-dock-splitter="left"]'
        const sidebarWidth = Effect.promise(async () => Number(await page.locator(splitter).getAttribute('aria-valuenow')))
        for (let step = 0; step < 20 && (yield* sidebarWidth) < 520; step += 1) yield* press(page, splitter, 'ArrowRight')
        assert.isAtLeast(yield* sidebarWidth, 520, 'the sidebar has the owner’s width')
        const failures: string[] = []
        const check = Effect.fn('check a layout')(function* (name: string, size: { readonly width: number; readonly height: number }) {
          yield* Effect.promise(() => page.setViewportSize(size))
          const at = yield* measure(page)
          failures.push(...faults(at, 360).map(fault => `${name} ${String(size.width)}x${String(size.height)}: ${fault}`))

          return at
        })
        const showSidebar = (shown: boolean) =>
          Effect.promise(async () => {
            if ((await dock.isVisible()) !== shown) await page.locator('#sidebar-toggle').click()
            await dock.waitFor({ state: shown ? 'visible' : 'hidden' })
          })
        for (const context of ['column', 'folded'] as const) {
          if (context === 'folded') yield* Effect.promise(() => page.locator('[data-part="context-fold"]').click())
          yield* Effect.promise(() => page.locator(`[data-context-slot="${context}"]`).waitFor({ state: 'attached' }))
          for (const sidebar of ['open', 'closed'] as const) {
            yield* showSidebar(sidebar === 'open')
            const name = `18 turns, sidebar ${sidebar}, context ${context}`
            for (const width of [900, 1024, 1180, 1366, 1440]) yield* check(name, { width, height: 720 })
            yield* check(name, { width: 1280, height: 600 })
            const at = yield* check(name, { width: 1280, height: 720 })
            if (context === 'column') yield* paths.shoot(page, `thread-room/1280-${sidebar}.png`)
            // The rail gives way only where room is short.
            if (sidebar === 'closed') assert.isNotNull(at.rail, 'a wide pane keeps its rail')
          }
        }
        yield* send(page, 18, 60)
        for (const sidebar of ['open', 'closed'] as const) {
          yield* showSidebar(sidebar === 'open')
          for (const height of [600, 720]) yield* check(`60 turns, sidebar ${sidebar}`, { width: 1280, height })
        }
        assert.deepStrictEqual(failures, [])
      }).pipe(Effect.scoped),
    liveTimeout,
  )

  it.effect(
    'a phone that asks for the marks keeps their 44 px rail beside the messages, and the composer in the window',
    () =>
      Effect.gen(function* () {
        const { invoke, open, paths } = yield* openSession(JSON.stringify(turnsOf(18)), { artifacts })
        yield* invoke('config.set', { key: 'web.threadMarks', value: 'rail' })
        const page = yield* open({ name: 'phone', width: 390, height: 844, touch: true })
        yield* send(page, 0, 18)
        for (const height of [600, 844]) {
          yield* Effect.promise(() => page.setViewportSize({ width: 390, height }))
          const at = yield* measure(page)
          assert.deepStrictEqual(faults(at, 314), [], `390x${String(height)}`)
          assert.strictEqual(at.rail?.width, 44)
          assert.isAbove(at.marks, 0)
        }
        yield* paths.shoot(page, 'thread-room/390.png')
      }).pipe(Effect.scoped),
    liveTimeout,
  )
})
