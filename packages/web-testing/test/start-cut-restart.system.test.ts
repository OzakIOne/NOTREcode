import { assert, describe, it } from '@effect/vitest'
import { type Browser, chromium, type Page } from '@playwright/test'
import { Effect, Exit, FileSystem, Path, Schedule, Scope } from 'effect'
import { platform, servedBundle, setupLeft, startOwnedServe } from '../src/index.ts'

/**
 * The server stops while a page fetches its own code: a real stop, on a real port that then answers nobody. The page is
 * never empty and starts by itself on the server that comes back.
 */
const openHeld = async (options: {
  readonly browser: Browser
  readonly url: string
  readonly held: RegExp
  readonly until: Promise<void>
  readonly viewport?: { readonly width: number; readonly height: number }
}) => {
  const context = await options.browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 800 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  let asked = () => {}
  const reached = new Promise<void>(resolve => {
    asked = resolve
  })
  await page.route(options.held, async route => {
    asked()
    await options.until
    await route.continue()
  })
  await page.goto(options.url, { waitUntil: 'commit' })
  await reached
  return page
}

const started = (page: Page) => page.locator('[role="tab"]').first().waitFor({ timeout: 60_000 })

/**
 * What the document says on its own, and whether a person can read it: `waitFor` calls a box outside the window visible,
 * so a start line laid out below a skeleton the size of the window would pass there and be unreachable here.
 */
const saysAlone = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const line = document.querySelector('[data-start-empty]')
      const link = line?.querySelector('a')
      if (!(line instanceof HTMLElement)) return 'the document has no start line'
      const outside = [line, ...(link instanceof HTMLElement ? [link] : [])].flatMap(element => {
        const box = element.getBoundingClientRect()
        const inside = box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth && box.height > 0
        return inside
          ? []
          : [
              `${element.localName} ${Math.round(box.top)}..${Math.round(box.bottom)} of ${innerHeight}, ${Math.round(box.left)}..${Math.round(box.right)} of ${innerWidth}`,
            ]
      })
      // A fixed box with neither `left` nor `right` takes its auto margins as 0: the line then stands at the left edge, so
      // the gaps either side are what says it is still in the middle of the window.
      const box = line.getBoundingClientRect()
      const gaps = `${Math.round(box.left)}px left, ${Math.round(innerWidth - box.right)}px right`
      const centred = Math.abs(box.left - (innerWidth - box.right)) <= 1
      if (outside.length > 0) return `outside the window: ${outside.join('; ')}`
      return centred ? '' : `not centred (${gaps})`
    }),
  )

describe('web: the server stops while a page fetches its code', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the page says so and starts by itself once a server is back, and the server logs the count',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-start-cut-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(path.join(home, 'config.json'), `${JSON.stringify(setupLeft({}), null, 2)}\n`)
          const bundle = path.join(yield* servedBundle, 'notre.mjs')
          const options = { bundle, home, cwd: project, env: { NOTRECODE_SHARED_SERVER: 'off' } }
          // The skeleton and the shell it becomes, from the same two widths, when a look is asked for.
          const shoot = (page: Page, name: string) =>
            Effect.gen(function* () {
              if (globalThis.process?.env.NOTRECODE_SCREENSHOTS !== '1') return
              const directory = path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'artifacts', 'start-cut')
              yield* fs.makeDirectory(directory, { recursive: true })
              yield* Effect.promise(() => page.screenshot({ path: path.join(directory, name), animations: 'disabled' }))
            })
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )

          const firstScope = yield* Scope.make()
          const first = yield* startOwnedServe(options).pipe(Scope.provide(firstScope))
          let stopped = () => {}
          const until = new Promise<void>(resolve => {
            stopped = resolve
          })
          const held = (files: RegExp, viewport?: { readonly width: number; readonly height: number }) =>
            Effect.promise(() => openHeld({ browser, url: first.url, held: files, until, ...(viewport === undefined ? {} : { viewport }) }))
          const documentOnly = /\/theme-boot\.js$|\/assets\/index-[^/]*\.js$/u
          const [noFirstModule, noViews, noScript, noScriptPhone] = yield* Effect.all(
            [
              held(/\/assets\/index-[^/]*\.js$/u),
              held(/\/assets\/page-views-[^/]*\.js$/u),
              held(documentOnly),
              held(documentOnly, { width: 390, height: 844 }),
            ],
            { concurrency: 'unbounded' },
          )
          yield* Scope.close(firstScope, Exit.void)
          stopped()

          yield* Effect.promise(async () => {
            for (const page of [noFirstModule, noViews]) await page.locator('[data-start-failed]').waitFor()
            // Not one script arrived: the document itself says so.
            await noScript.getByText('The page has not started yet.').waitFor()
          })
          // And it says so where a person can read it: inside the window, with its reload link, in the middle, at both
          // widths.
          for (const page of [noScript, noScriptPhone]) assert.strictEqual(yield* saysAlone(page), '')
          yield* shoot(noScript, 'skeleton-1280.png')
          yield* shoot(noScriptPhone, 'skeleton-390.png')

          const second = yield* startOwnedServe({ ...options, port: Number(new URL(first.url).port) })
          yield* Effect.promise(() => Promise.all([noFirstModule, noViews].map(started)))
          // The same pages once the shell is drawn, so the skeleton's bands can be held against the real thing.
          yield* shoot(noFirstModule, 'shell-1280.png')
          const phoneShell = yield* Effect.promise(async () => {
            const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
            const page = await context.newPage()
            await page.goto(second.url)
            // A phone has no tab strip in view: its bar, and the shell drawn under it, are the frame there.
            await page.locator('#phone-nav').waitFor({ state: 'attached', timeout: 60_000 })
            await page.locator('[data-wb-root]').first().waitFor({ state: 'attached', timeout: 60_000 })
            return page
          })
          yield* shoot(phoneShell, 'shell-390.png')
          yield* second.stderr.pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: text => text.includes('page code did not arrive: ') }),
            Effect.timeout('10 seconds'),
          )

          // A newer build is served and the document's own file is gone: the server answers 404 for it.
          const newer = yield* Effect.promise(async () => {
            const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
            const page = await context.newPage()
            await page.route(
              url => url.pathname === '/',
              async route => {
                const response = await route.fetch()
                await route.fulfill({ response, body: (await response.text()).replace(/\/assets\/index-[\w-]+\.js/u, '/assets/index-00000000.js') })
              },
              { times: 1 },
            )
            const gone = page.waitForResponse(response => response.url().endsWith('/assets/index-00000000.js'))
            await page.goto(second.url, { waitUntil: 'commit' })
            assert.strictEqual((await gone).status(), 404)
            await started(page)
            return page
          })

          // A field on the page may hold what a person typed: the page keeps it and leaves the reload to them.
          yield* Effect.promise(async () => {
            await newer.evaluate(() => {
              const field = document.createElement('textarea')
              field.id = 'typed-here'
              document.getElementById('app')?.append(field)
            })
            await newer.locator('#typed-here').fill('not saved yet')
            await newer.evaluate(() => dispatchEvent(new CustomEvent('notrecode:start-cut', { cancelable: true, detail: '/assets/late-00000000.js' })))
            await newer.getByText('Reload the page once you have kept what you typed.').waitFor()
            assert.strictEqual(await newer.locator('#typed-here').inputValue(), 'not saved yet')
          })
        }).pipe(Effect.scoped),
      // Starts the built server twice and a browser; a cut start tries for 8 s, and the document speaks after 10 s.
      240_000,
    )
  })
})
