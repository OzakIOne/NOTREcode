import { invokeOperation } from '@notrecode/kernel-test/child'
import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, openSession, openSettings, platform, pressKey, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * The Activity panel and Settings › Triggers keep their choices in the address bar (`url-state.ts`): the timeline's
 * level, window and open row, and the trigger whose history is open. This drives the real page — a reload, and
 * Back/Forward over an entry the address bar names — instead of trusting the models, so a view that keeps the choice in
 * its own state only fails here. One session per view, each at 1280 and 390 px.
 *
 * After a reload the checks read the DOM, not the layout: a phone draws one panel at a time behind its switcher and a
 * dock comes back panel by panel, so a view that is restored is attached and carries its state, not necessarily drawn.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** One scripted turn, so the thread the activity test starts has a run in the timeline. */
const script = JSON.stringify([{ text: ['Done.'] }])

/** Waits for the first match to be drawn: a launcher, a chip and a row are clicked after this. */
const seeFirst = (page: Page, selector: string, timeout = 15_000) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'visible', timeout }))

/** Waits for an element to exist, drawn or not: what a reload restored on a phone is behind the switcher. */
const seeAttached = (page: Page, selector: string, timeout = 30_000) =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout }))

/**
 * Waits until the address bar carries `expected` for one field of a plugin view's URL state (`null`: carries none),
 * under the panel-less name (`p.triggers.trigger`) or a panel's own (`p.activity.p3.level`). A view writes it through a
 * Command after it redraws, so the address bar is waited on, never read once.
 */
const seeUrlField = (page: Page, plugin: string, name: string, expected: string | null) =>
  Effect.promise(() =>
    page
      .waitForFunction(
        ([plugin, name, expected]) => {
          const pattern = new RegExp(`^p\\.${plugin.replaceAll('.', '\\.')}(?:\\.p\\d+)?\\.${name}$`, 'u')
          const values = [...new URL(location.href).searchParams].filter(([key]) => pattern.test(key)).map(([, value]) => value)
          return expected === null ? values.length === 0 : values.includes(expected)
        },
        [plugin, name, expected] as const,
        { timeout: 10_000 },
      )
      .catch(() => Promise.reject(new Error(`the address bar never carried ${plugin}.${name}=${expected}: ${page.url()}`))),
  )

/** The name a plugin view's field is written under now (`p.activity.p3.since`), for a test that pushes its own entry. */
const urlFieldName = (page: Page, plugin: string, name: string) =>
  Effect.promise(async () => {
    const pattern = new RegExp(`^p\\.${plugin.replaceAll('.', '\\.')}(?:\\.p\\d+)?\\.${name}$`, 'u')
    return [...new URL(page.url()).searchParams.keys()].find(key => pattern.test(key)) ?? `p.${plugin}.${name}`
  })

/** Waits on one attribute of the first match, so a view that restores the choice fails on this step, never silently. */
const seeAttribute = (page: Page, selector: string, attribute: string, value: string, timeout = 20_000) =>
  Effect.promise(() =>
    page.waitForFunction(([s, a, v]) => document.querySelector(s)?.getAttribute(a) === v, [selector, attribute, value] as const, { timeout }),
  )

/** Waits for `selector` to match nothing, optionally: an absence cannot wait for what should never appear. */
const seeGone = (page: Page, selector: string, timeout = 20_000) =>
  Effect.promise(() => page.waitForFunction(s => document.querySelectorAll(s).length === 0, selector, { timeout }))

/**
 * Picks one window or level from the Activity filter menus (PP5): the wide row's own menu when it is drawn, else the
 * narrow pane's one Filter menu, which stays open after a pick, so Escape closes it.
 */
const pickFilter = (page: Page, group: 'since' | 'level', value: string) =>
  Effect.promise(async () => {
    const menu = (await page.locator(`#activity-panel [data-filter-menu="${group}"]`).isVisible()) ? group : 'all'
    await page.locator(`#activity-panel [data-filter-menu="${menu}"]`).click()
    await page.locator(`#activity-filter-${menu} [data-filter-${group}="${value}"]`).click()
    if (menu === 'all') await page.keyboard.press('Escape')
  })

/** The choice a filter names, as the wide row's trigger carries it at every width (drawn or not). */
const seeFilter = (page: Page, group: 'since' | 'level', label: string) =>
  seeAttribute(page, `#activity-panel [data-filter-menu="${group}"]`, 'data-filter-value', label)

/** Runs one palette row by name: a panel island (Activity) has no other launcher. */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeFirst(page, '#palette-input')
    yield* fill(page, '#palette-input', query)
    yield* Effect.promise(async () => {
      const row = page.locator('#palette-list [role="option"]', { hasText: query }).first()
      await row.waitFor({ timeout: 10_000 })
      await row.click()
    })
  })

/**
 * The Activity panel after a reload. A dock comes back panel by panel (a phone draws one at a time, and a panel added
 * just before the reload may not have reached the stored layout yet), so when the panel is not there this opens it the
 * way a person does — from the palette. Either way the instance reads the address bar, which is the claim under test.
 */
const seeActivity = (page: Page) => {
  const attempt = Effect.promise(() =>
    page
      .locator('#activity-panel')
      .first()
      .waitFor({ state: 'attached', timeout: 10_000 })
      .then(
        () => true,
        () => false,
      ),
  )
  return Effect.gen(function* () {
    if (yield* attempt) return
    yield* openFromPalette(page, 'Activity')
    yield* seeAttached(page, '#activity-panel')
  })
}

/** One sent message, so the thread's run is in the timeline the panel reads. */
const startThread = (page: Page, title: string) =>
  Effect.gen(function* () {
    yield* seeFirst(page, '#message-draft')
    yield* fill(page, '#message-draft', title)
    yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
    yield* seeFirst(page, `#thread-title:has-text("${title}")`, 30_000)
  })

/**
 * Pushes an address-bar entry of its own, which the next Back and Forward then walk over: `null` removes a parameter,
 * a value sets it. The shell writes the entries a person walks; this one only says which entry Back lands on.
 */
const pushSearch = (page: Page, changes: Readonly<Record<string, string | null>>) =>
  Effect.promise(() =>
    page.evaluate(entries => {
      const url = new URL(location.href)
      for (const [name, value] of entries) {
        if (value === null) url.searchParams.delete(name)
        else url.searchParams.set(name, value)
      }
      history.pushState(null, '', url)
    }, Object.entries(changes)),
  )

describe('the activity and trigger choices live in the address bar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Activity restores its level and its open row on reload, and Back/Forward are those choices again',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* startThread(page, `Activity url ${viewport.name}`)
            yield* openFromPalette(page, 'Activity')
            yield* seeFirst(page, '#activity-panel')
            // The run the thread just made is one row: the open-row check needs a row to open.
            yield* seeFirst(page, '#activity-list [data-activity-toggle^="run:"]', 30_000)

            // The severity filter lands in the address bar, and a reload boots on it.
            yield* pickFilter(page, 'level', 'warn')
            yield* seeFilter(page, 'level', 'Warn')
            // The level is in the address bar.
            yield* seeUrlField(page, 'activity', 'level', 'warn')
            yield* Effect.promise(() => page.reload())
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* seeActivity(page)
            yield* seeFilter(page, 'level', 'Warn')

            // Every level again (the parameter goes), then a window and one open row: both land in the address bar, and a
            // reload brings them back together. The window keeps the run the thread just made, so the row is there.
            yield* pickFilter(page, 'level', '')
            yield* seeFilter(page, 'level', 'All')
            // Every level means no parameter.
            yield* seeUrlField(page, 'activity', 'level', null)
            const row = yield* Effect.promise(async () => {
              // Click the row by the id just read: a row that arrives meanwhile moves `first()` to another one. The thread's run,
              // not a session row: a page's own session is a new one after the reload, so its row would not come back.
              const id = await page.locator('#activity-list [data-activity-toggle^="run:"]').first().getAttribute('data-activity-toggle')
              await page.locator(`#activity-list [data-activity-toggle="${id}"]`).click()
              return id
            })
            assert.isNotNull(row, 'a row carries its id')
            // The open row is in the address bar.
            yield* seeUrlField(page, 'activity', 'entry', row ?? '')
            yield* pickFilter(page, 'since', '30m')
            yield* seeFilter(page, 'since', '30m')
            // The panel writes the address bar right after it redraws: the reload waits for it.
            yield* seeUrlField(page, 'activity', 'since', '30m')

            yield* Effect.promise(() => page.reload())
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* seeActivity(page)
            yield* seeFilter(page, 'since', '30m')
            yield* seeAttribute(page, `[data-activity-toggle="${row}"]`, 'aria-expanded', 'true')
            // The panel a reload drew from its own URL state (`p.activity.<panel>.since`, `.entry`).
            yield* paths.shoot(page, `activity-url-${viewport.name}-restored.png`)

            // Back and Forward are the choices the address bar names, not this instance's leftover state.
            yield* seeUrlField(page, 'activity', 'since', '30m')
            yield* pushSearch(page, { [yield* urlFieldName(page, 'activity', 'since')]: '7d' })
            yield* Effect.promise(() => page.goBack())
            yield* seeFilter(page, 'since', '30m')
            yield* Effect.promise(() => page.goForward())
            yield* seeFilter(page, 'since', '7d')
            // Forward names the window again.
            yield* seeUrlField(page, 'activity', 'since', '7d')
          }
          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }),
      // Two viewports, each with a thread, a palette row and a reload: the browser and the dev server are the cost, not a
      // sleep.
      180_000,
    )

    it.effect(
      'Triggers restores the trigger whose history is open on reload, and Back/Forward open and close it',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
            const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
            assert.isNotNull(server, 'the page carries its transport URL')
            assert.isNotNull(token, 'the page carries its token')
            const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
            const created = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ id: Schema.String, summary: Schema.String })))(
              yield* call('triggers.create', {
                name: `nightly check ${viewport.name}`,
                source: { type: 'cron', config: { expression: '0 3 * * *' } },
                action: { _tag: 'Invoke', operation: 'threads.list', input: {} },
              }),
            )
            // One fire in its history, so the open row has something to show: a dry run records why it would have run.
            yield* call('triggers.fire', { id: created.id, summary: 'a nightly check', dryRun: true })

            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Triggers')
            yield* seeFirst(page, '#triggers-panel', 30_000)
            yield* Effect.promise(() => page.locator(`[data-trigger-history="${created.id}"]`).click())
            yield* seeFirst(page, `[data-history="${created.id}"]`)
            // The open trigger is in the address bar.
            yield* seeUrlField(page, 'triggers', 'trigger', created.id)

            // A reload boots on the trigger the address bar names, and reads its history again. A wide screen keeps the
            // section drawn, so its rows are there at once; a phone's Settings comes back to its list with that section
            // selected, and the history is what the next tap opens — the same rows either way, from the URL.
            yield* Effect.promise(() => page.reload())
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* seeAttribute(page, '[data-settings-section][aria-selected="true"]', 'data-settings-section', 'plugin:triggers')
            if (viewport.width >= 768) yield* seeFirst(page, `[data-history="${created.id}"] [data-fire-list]`, 30_000)
            yield* settingsTab(page, 'Triggers')
            yield* seeFirst(page, `[data-history="${created.id}"] [data-fire-list]`, 30_000)

            // Back and Forward are the address bar's trigger: Forward names none, and the history closes.
            yield* pushSearch(page, { [yield* urlFieldName(page, 'triggers', 'trigger')]: null })
            yield* Effect.promise(() => page.goBack())
            yield* seeAttached(page, `[data-history="${created.id}"]`)
            yield* Effect.promise(() => page.goForward())
            yield* seeGone(page, `[data-history="${created.id}"]`)
            // Forward names no trigger.
            yield* seeUrlField(page, 'triggers', 'trigger', null)
          }
          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }),
      // Two viewports, each with a real trigger, a Settings dialog and a reload: the trigger is one operation call, the
      // rest is the browser.
      180_000,
    )
  })
})
