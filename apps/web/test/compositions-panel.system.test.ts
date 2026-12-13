import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, pressKey, type Viewport } from '@notrecode/web-testing'

/**
 * The Compositions panel on the real dev app, at 1280 and 390 px: a proposal written from the palette lists in the
 * plugin's own island, opens with its field diff, and a person approves it — which saves it as a composition version and
 * applies it as one generation. The phone then restores an earlier version through the panel's confirmation, so
 * `compositions.rollback` asks once before it changes which code runs.
 *
 * ⌘K opens the panel: a plugin-contributed kind is opened through the generic panel opener, and its island code is
 * fetched only then (nothing of it is in the page's entry chunk).
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** How many proposals the panel must list once the palette wrote one. */
const proposalsList = '#compositions-proposals [data-proposal]'

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** Whether a selector matches within `timeout`: an absence that must not fail names the next attempt instead. */
const appears = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

/**
 * One palette row, opened. The palette re-renders its rows as `tools.list` and the generated form code arrive — and a
 * tool row exists only while the query names it — so each attempt types the query again and clicks again, and the last
 * one lets the wait say which selector never came.
 */
const openPaletteRow = (page: Page, row: { readonly query: string; readonly value: string; readonly opened: string }) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      yield* fill(page, '#palette-input', row.query)
      const selector = `#palette-list [data-value="${row.value}"]`
      if (!(yield* appears(page, selector, 10_000))) continue
      yield* clickOn(page, selector)
      if (yield* appears(page, row.opened, 5_000)) return
    }
    yield* seeWithin(page, row.opened)
  })

/**
 * Waits for an element to be drawn or to say `text`, bounded: a step that never arrives names its selector and the text
 * it waited for instead of spending the test's whole budget on silence.
 */
const seeWithin = (page: Page, selector: string, options: { readonly text?: string; readonly timeout?: number } = {}) =>
  Effect.promise(() =>
    page
      .locator(selector, options.text === undefined ? {} : { hasText: options.text })
      .first()
      .waitFor({ state: 'attached', timeout: options.timeout ?? 60_000 }),
  )

/** Waits until a selector matches nothing: the palette is closed, so the next ⌘K opens it instead of toggling it shut. */
const detached = (page: Page, selector: string, timeout = 10_000) => Effect.promise(() => page.locator(selector).waitFor({ state: 'detached', timeout }))

/**
 * Writes one pending proposal through the palette: `compositions.propose` is an exposed operation, so its generated
 * form is how a page (or an agent given the same tool) proposes a change. The change sets an option nothing reads, so
 * approving it changes the composition without changing behavior.
 *
 * It leaves the palette open on its list, so the panel is opened from the same palette: closing it here and pressing
 * ⌘K again races the close against the next open, and a sheet that reopens mid-close swallows the second press.
 */
const propose = (page: Page, reason: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeWithin(page, '#palette-input')
    yield* openPaletteRow(page, {
      query: '> compositions.propose',
      value: 'tool:compositions.propose',
      opened: '#tool-form[data-operation="compositions.propose"]',
    })
    // Three fields, asked one at a time: the reason, the changes (one list entry with its operation and options), and
    // the optional document, left empty.
    yield* fill(page, '#tool-field-reason', reason)
    yield* clickOn(page, '#tool-run')
    yield* clickOn(page, '[data-setting-add="tool-changes"]')
    yield* fill(page, '#tool-field-changes-0-operation', 'threads.list')
    yield* clickOn(page, 'details[data-json-disclosure]:has(#tool-field-changes-0-options) > summary')
    yield* fill(page, '#tool-field-changes-0-options', JSON.stringify({ proofNote: reason }))
    yield* clickOn(page, '#tool-run')
    yield* seeWithin(page, '#tool-step', { text: '3/3' })
    yield* clickOn(page, '#tool-run')
    // Its render spec prints the proposal's status: `proposal pr_… (pending) by …`.
    yield* seeWithin(page, '#tool-result', { text: 'pending' })
    // Back steps through the fields, then to the rows.
    yield* clickOn(page, '#tool-back')
    yield* clickOn(page, '#tool-back')
    yield* clickOn(page, '#tool-back')
    yield* detached(page, '#tool-result')
  })

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openCompositions = (page: Page) =>
  openPaletteRow(page, { query: 'Open Compositions', value: 'action:panel.open:compositions', opened: '#compositions-panel' })

describe('Compositions panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists a proposal with its diff, approves it as a version, and rolls a version back through a confirmation',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-compositions-${name}.png`)
            const reason = `Set an option nothing reads (${viewport.name})`

            yield* propose(page, reason)
            yield* openCompositions(page)
            // The panel lists the proposal the palette just wrote, and opens it: its diff is drawn without a press.
            yield* seeWithin(page, proposalsList)
            yield* seeWithin(page, '#compositions-proposals [data-proposal-status="pending"]')
            yield* seeWithin(page, '#compositions-panel [data-proposal-diff]', { text: reason })
            yield* seeWithin(page, '#compositions-panel [data-changes]', { text: 'proofNote' })
            yield* shoot('01-pending-proposal')

            // A phone taps Approve instead of clicking it, so the control has to be a 44 px target there.
            if (viewport.touch === true) yield* seeTouchTarget(page, '#compositions-proposals [data-action="approve"]')
            yield* clickOn(page, '#compositions-proposals [data-action="approve"]')
            // The decision reloads the panel: the notice names the version, the row says approved, history lists it.
            yield* seeWithin(page, '#compositions-notice', { text: 'is active.' })
            yield* seeWithin(page, '#compositions-proposals [data-proposal-status="approved"]')
            yield* seeWithin(page, '#compositions-history [data-version]')
            yield* seeWithin(page, '#compositions-history [data-version-active="true"]', { text: 'active' })
            yield* shoot('02-approved')

            if (viewport.touch === true) {
              // Restoring the version this page's approval replaced: the panel asks first, and only its own button calls
              // compositions.rollback. The row is the newest one that is not active — a rollback of the active version
              // would change nothing, so its button is disabled.
              const restorable = '#compositions-history [data-version]:not([data-version-active="true"])'
              yield* seeWithin(page, restorable)
              const version = yield* Effect.promise(() => page.locator(restorable).first().getAttribute('data-version'))
              assert.isNotNull(version, 'the history lists a version to restore')
              yield* clickOn(page, `${restorable} [data-version-action="rollback"]`)
              yield* seeWithin(page, `[data-confirm-rollback="${version}"]`)
              yield* seeWithin(page, `[data-confirm-rollback="${version}"]`, { text: 'It changes which code runs' })
              yield* shoot('03-rollback-confirmation')
              yield* clickOn(page, '[data-action="confirm-rollback"]')
              yield* seeWithin(page, '#compositions-notice', { text: `Restored v${version} as` })
              yield* shoot('04-rolled-back')
            }

            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of a palette proposal and a decision:
      // the first palette open waits for Vite to transform the generated form chunk, which a cold cache makes slow.
      240_000,
    )
  })
})
