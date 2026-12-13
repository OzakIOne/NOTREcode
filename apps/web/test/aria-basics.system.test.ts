import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * Owner round 17 (item 6): an ARIA pass over the main surfaces, as a focused check since no axe-style library is
 * installed. On the thread page (sidebar, thread header, composer, start bar) and with the composer's menu open:
 *
 * 1. every control has an accessible name;
 * 2. every popup trigger says whether its popup is open (`aria-haspopup` with `aria-expanded`);
 * 3. the composer field announces its suggestion list as a combobox does (`aria-expanded`, `aria-controls`, and the
 *    highlighted row as `aria-activedescendant`);
 * 4. the run state is a live region, so a turn starting or ending is read out.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** The controls with no accessible name, and the popup triggers that do not say whether their popup is open. */
const violations = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const visible = (element: Element) => element instanceof HTMLElement && element.offsetParent !== null && element.getClientRects().length > 0
      const named = (element: Element) => {
        const label = element.getAttribute('aria-label')?.trim() ?? ''
        const labelledBy = (element.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .some(id => (document.getElementById(id)?.textContent?.trim() ?? '') !== '')
        const ownLabel = element instanceof HTMLInputElement && element.labels !== null && element.labels.length > 0
        const text = (element instanceof HTMLElement ? element.innerText : element.textContent)?.trim() ?? ''
        const title = element.getAttribute('title')?.trim() ?? ''
        const placeholder = element.getAttribute('placeholder')?.trim() ?? ''
        return label !== '' || labelledBy || ownLabel || text !== '' || title !== '' || placeholder !== ''
      }
      const describe = (element: Element) =>
        `${element.tagName.toLowerCase()}${element.id === '' ? '' : `#${element.id}`}${element.getAttribute('data-part') === null ? '' : `[data-part=${element.getAttribute('data-part')}]`}`
      const controls = [
        ...document.querySelectorAll(
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="combobox"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable="true"]',
        ),
      ].filter(visible)
      const unnamed = controls.filter(element => !named(element)).map(describe)
      const triggers = [...document.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"])')].filter(visible)
      const silent = triggers.filter(element => element.getAttribute('aria-expanded') === null).map(describe)
      return { unnamed, silent }
    }),
  )

describe('web: ARIA basics on the main surfaces', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names every control, says whether each popup is open, announces the composer list and the run state',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          const field = '[data-part="composer-card"] [contenteditable]'
          yield* seeVisible(page, field, 15_000)
          yield* seeVisible(page, '[data-part="start-bar-row"] button[data-start-host]', 15_000)
          const closed = yield* violations(page)
          assert.deepStrictEqual(closed, { unnamed: [], silent: [] }, 'the thread page')

          // The composer's list: the field is its combobox.
          yield* Effect.promise(() => page.locator(field).first().click())
          yield* Effect.promise(() => page.keyboard.type('/'))
          yield* seeAttached(page, '#mentions [data-mention] >> nth=0')
          const combobox = yield* Effect.promise(() =>
            page.evaluate(selector => {
              const element = document.querySelector(selector)
              const active = document.getElementById(element?.getAttribute('aria-activedescendant') ?? '')
              return {
                role: element?.getAttribute('role') ?? null,
                expanded: element?.getAttribute('aria-expanded') ?? null,
                controls: element?.getAttribute('aria-controls') ?? null,
                active: active?.getAttribute('data-active') ?? null,
              }
            }, field),
          )
          assert.deepStrictEqual(
            combobox,
            { role: 'combobox', expanded: 'true', controls: 'mentions', active: 'true' },
            'the composer field is the list’s combobox',
          )
          const opened = yield* violations(page)
          assert.deepStrictEqual(opened, { unnamed: [], silent: [] }, 'with the composer list open')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.tryPromise(() =>
            page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-expanded') === 'false', field, { timeout: 5_000 }),
          ).pipe(Effect.catch(() => Effect.die(new Error('the field does not say its list closed'))))

          // The run state reads out a turn starting and ending.
          const live = yield* Effect.promise(() => page.evaluate(() => document.getElementById('run-state')?.closest('[aria-live], [role="status"]') !== null))
          assert.isTrue(live, 'the run state is a live region')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      90_000,
    )
  })
})
