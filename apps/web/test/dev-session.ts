import type { Locator, Page } from '@playwright/test'
import { waitStep, type Viewport } from '@notrecode/web-testing'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

export { engine, openSession, platform, devServer, type Shoot, type Viewport, waitStep, webmcpBrowser } from '@notrecode/web-testing'

/** Waits for an element holding `text` to be drawn. */
export const seeText = (page: Page, selector: string, text: string) =>
  waitStep({ page, step: `see "${text}" in ${selector}`, locator: page.locator(selector, { hasText: text }) })

/** Waits for an element to exist, drawn or not (a state carried only by an attribute and screen-reader text). */
export const seeAttached = (page: Page, selector: string) =>
  waitStep({ page, step: `see ${selector} attached`, locator: page.locator(selector), state: 'attached' })

/**
 * Reloads a page the dev server built so it talks to another server (a `notre serve`): only the transport's meta tag
 * changes, so the app under test is the real one. Open the page with `openAt(…, { serviceWorkers: 'block' })`: a
 * worker answers navigations before a Playwright route (playwright#1090).
 */
export const pointAtServer = (page: Page, wsUrl: string) =>
  Effect.gen(function* () {
    const devUrl = page.url()
    yield* Effect.promise(async () => {
      await page.route('**/*', async route => {
        if (route.request().resourceType() !== 'document') return route.continue()
        const response = await route.fetch()
        const body = (await response.text()).replace(/(<meta name="notrecode-ws" content=")[^"]*(")/u, `$1${wsUrl}$2`)
        await route.fulfill({ response, body })
      })
      await page.goto('about:blank')
      await page.goto(devUrl)
    })
    // The wide layout shows the connection dot; a phone hides it until its drawer opens, so wait on presence.
    yield* seeAttached(page, '#connection[data-status="connected"]')
    const served = yield* Effect.promise(() => page.locator('meta[name="notrecode-ws"]').getAttribute('content'))
    if (served !== wsUrl) return yield* Effect.die(new Error(`the page talks to ${String(served)}, not this notre serve at ${wsUrl}`))
  })

/** Waits for every element `selector` matches to leave the page. */
export const seeGone = (page: Page, selector: string) => waitStep({ page, step: `see ${selector} gone`, locator: page.locator(selector), state: 'detached' })

/**
 * Waits for an element to be drawn, visible to the person: an island's host left `hidden` keeps its whole view out of
 * the layout. Bounded, because a view that never appears must name its selector instead of spending the test's budget.
 */
export const seeVisible = (page: Page, selector: string, timeout = 5_000) => Effect.promise(() => page.locator(selector).waitFor({ state: 'visible', timeout }))

/** Fills a field once it is drawn; a field that never comes fails naming it, with the page's state. */
export const fill = (page: Page, selector: string, value: string) =>
  waitStep({ page, step: `fill ${selector}`, locator: page.locator(selector) }).pipe(Effect.andThen(Effect.promise(() => page.fill(selector, value))))

/**
 * The composer's draft, as the page's draft readers see it: the editor's `value` (`composer-editor.ts`), each reference
 * as its token. A contenteditable field has no `inputValue`.
 */
export const composerValue = (locator: Locator): Promise<string> => locator.evaluate(node => ('value' in node ? String(node.value) : ''))

export const click = (page: Page, role: 'button' | 'tab', name: string) => Effect.promise(() => page.getByRole(role, { name, exact: true }).click())

export const press = (page: Page, selector: string, key: string) => Effect.promise(() => page.press(selector, key))

/** A key pressed at the page level, where the shell answers shortcuts. */
export const pressKey = (page: Page, key: string) => Effect.promise(() => page.keyboard.press(key))

export const count = (page: Page, selector: string, text: string) => Effect.promise(() => page.locator(selector, { hasText: text }).count())

export const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).innerText())

/** The layout's main-area groups: each side dock is a group too, with its own menu, body and a rail of tabs. */
export const centerGroup = '[data-wb-center] [data-wb-group]'

/** The layout's phone breakpoint (`phoneQuery` in packages/docklayout): one panel at a time behind the switcher. */
const isPhone = (viewport: Viewport) => viewport.width < 768

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`

/**
 * `notre` on a session's own home, as the CLI beside the running server: for the operations a page may not call (a
 * plugin's own writes, `threads.link`). Anything but exit 0 is the environment, not the behaviour under test.
 */
export const notreCli = (home: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cliMain, ...args], {
            cwd: home,
            env: { HOME: home, NOTRECODE_HOME: home },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        const [code, output] = yield* Effect.all([handle.exitCode, handle.all.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
        if (Number(code) !== 0) return yield* Effect.die(new Error(`notre ${args.join(' ')} exited ${code}: ${output}`))

        return output
      }),
    )
  })

/**
 * Picks an entry of the thread list's filters popover (DSH's "All threads ▾"), as a person does: `filter:archived`,
 * `sort:title`, `group:project` or `select`. An order or a grouping keeps the popover open, so it is closed after.
 */
export const listOption = (page: Page, value: string) =>
  Effect.promise(async () => {
    await page.locator('#thread-filters').click()
    await page.locator(`[data-list-option="${value}"]`).click()
    if (await page.locator('#thread-filters-menu').isVisible()) await page.keyboard.press('Escape')
    await page.locator('#thread-filters-menu').waitFor({ state: 'hidden', timeout: 5_000 })
  })

/** Picks `value` in the SelectField whose trigger is `#id`, as a person does: open it, click the option, see it close. */
export const pickOption = (page: Page, id: string, value: string): Effect.Effect<void> =>
  Effect.promise(async () => {
    await page.locator(`#${id}`).click()
    const option = page.locator(`[data-select-option="${id}"][data-value="${value}"]`)
    await option.click()
    await option.waitFor({ state: 'hidden', timeout: 5_000 })
  })

/** The thread list: a phone shows it from the switcher's Threads tab; a wide screen docks it on the left already. */
export const openThreads = (page: Page, viewport: Viewport) =>
  isPhone(viewport) ? Effect.promise(() => page.locator('[data-wb-switch]', { hasText: /^Threads$/u }).click()) : Effect.void

/** The app's controls (Board, Settings, theme): a phone's Menu drawer, a wide screen's rail foot (nothing to open). */
export const openMenu = (page: Page, viewport: Viewport) => (isPhone(viewport) ? click(page, 'button', 'Menu') : Effect.void)

/** True once `locator` is attached within `timeout`; a late one answers false instead of failing. */
const attachedWithin = (locator: Locator, timeout: number) =>
  Effect.promise(() =>
    locator.waitFor({ state: 'attached', timeout }).then(
      () => true,
      () => false,
    ),
  )

/**
 * The Settings dialog, from the app's controls. The strip those controls live in re-renders as the plugin list and the
 * install prompt arrive (`Board`, `Install`, `Notifications`, `Pair WebMCP` appear and push `Settings` sideways), so a
 * click meant for `Settings` can land on the control next door and open nothing. The control itself says whether the
 * press reached the shell: `aria-busy` while the dialog's code loads on its first open, `aria-expanded` once it is open.
 * Only a press the control never saw is repeated; a reached one waits for the dialog, however long its code takes.
 */
export const openSettings = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    // The session asks for the dialog (`NOTRECODE_WEB_SETTINGS_OPENS_IN=overlay`); a press before the page read it opens a tab.
    yield* waitStep({ page, step: 'Settings opens as a dialog', locator: page.locator('#open-settings[data-opens-in="overlay"]').first(), state: 'attached' })
    const pressed = page.locator('#open-settings[aria-busy="true"], #open-settings[aria-expanded="true"]').first()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // A press that missed may have closed the phone's menu: open it again, never toggle it shut.
      if (isPhone(viewport) && (yield* Effect.promise(() => page.locator('#open-settings:visible').count())) === 0) yield* openMenu(page, viewport)
      yield* Effect.promise(() =>
        page
          .locator('#open-settings:visible')
          .click({ timeout: 5_000 })
          .catch(() => undefined),
      )
      if (yield* attachedWithin(pressed, 5_000)) break
    }
    yield* waitStep({ page, step: 'the Settings dialog draws', locator: page.getByRole('dialog') })
  })

/** A Settings section, scoped to the dialog: `Usage` and `Traces` also name the rail's tabs behind it. */
export const settingsTab = (page: Page, name: string) =>
  Effect.promise(async () => {
    const dialog = page.getByRole('dialog')
    // A phone shows the list and the section one at a time: Back returns to the list before the next section is chosen.
    // The pushed state says so, not a glance at Back: a section on the shared panel page (ed2b57d75) redraws its Back
    // row as it loads, and a glance in that moment skipped it and waited on a list row behind the section.
    if ((await dialog.locator('#settings-sections-island[data-pushed="true"]').count()) > 0) await dialog.locator('#settings-section-back').click()
    // The list grows as each plugin island and plugin section arrives: click once the row is drawn, not before.
    const row = dialog.getByRole('tab', { name, exact: true })
    await row.waitFor({ state: 'visible', timeout: 30_000 })
    await row.click()
  })
