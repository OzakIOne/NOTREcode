import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * An open tool disclosure is still the row the person opened after its call is released and the step posts, in the
 * real app.
 *
 * The turn parks on a gated tool call (`demo_write`, approval mode ask). The person opens the row and leaves the focus
 * on its head; releasing the call answers the approval card, the call finishes and the step's answer posts under it.
 * The row must stay one row, open, the node they touched, with the focus still on its head.
 *
 * The release below is the Approve button's own click event, not a pointer press: a pointer press moves the focus to
 * the card, and the card unmounts with the answer, so the browser would drop the focus whoever owned it. Everything
 * else is the app's real path: the scripted model, the loop's approval gate, the posted step.
 *
 * Screenshots under `apps/web/artifacts/g2-tool-row-handoff/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true },
]

const toolRow = '#messages [data-part="tool"]'
const toolHead = '[data-part="tool-head"]'
const toolBody = '[data-part="tool-body"]'

/** Per viewport: one turn that writes a note behind the approval gate, and the answer after it. */
const script = JSON.stringify(
  viewports.flatMap(() => [{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { text: ['Saved.'] }]),
)

describe('an open tool disclosure keeps its row through the release of its call', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'stays open, the same node, with the focus the person left on its head',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `g2-tool-row-handoff/${viewport.name}-${name}.png`)

            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')
            yield* seeAttached(page, toolRow)
            assert.strictEqual(yield* Effect.promise(() => page.locator(toolRow).count()), 1, 'one row for the parked call')

            yield* Effect.promise(() => page.locator(toolHead).first().click())
            // The press redraws the row on the next frame: wait for it rather than read the attribute in the same tick.
            yield* seeAttached(page, `${toolHead}[aria-expanded="true"]`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(toolHead).first().getAttribute('aria-expanded')), 'true', 'the person opened the row')
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => (document.activeElement === null ? null : document.activeElement.getAttribute('data-part')))),
              'tool-head',
              'the head the person pressed holds the focus',
            )
            // The node they opened, marked on itself: a replaced row loses the mark with the node.
            yield* Effect.promise(() =>
              page
                .locator(toolRow)
                .first()
                .evaluate(node => node.setAttribute('data-g2-opened', 'live')),
            )
            yield* shoot('01-live-open')

            yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).dispatchEvent('click'))
            yield* seeText(page, '#messages', 'Saved.')
            yield* seeAttached(page, '#messages [data-part="tool"][data-status="done"]')

            assert.strictEqual(yield* Effect.promise(() => page.locator(toolRow).count()), 1, 'the released call is still one row')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(`${toolRow}[data-g2-opened="live"]`).count()),
              1,
              'the row after the release is the node the person opened',
            )
            assert.strictEqual(yield* Effect.promise(() => page.locator(toolHead).first().getAttribute('aria-expanded')), 'true', 'the row is still open')
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => (document.activeElement === null ? null : document.activeElement.getAttribute('data-part')))),
              'tool-head',
              'the focus never left the head',
            )
            yield* seeText(page, toolBody, 'hello')
            yield* shoot('02-posted-open')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + the runtime) and Chromium, then one gated turn on each of four pages.
      150_000,
    )
  })
})
