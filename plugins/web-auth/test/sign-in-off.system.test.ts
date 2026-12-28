import { assert, describe, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { openMenu, platform, seeAttached, seeVisible, servedBundle, startServe, unfoldSettings, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * notrecode with no sign-in (PP7, owner r14: "usable without signing in anywhere"; 2026-12-04: "no sign-in friction when
 * local"): the owner's own `notre serve` on loopback opens straight into the app, web-auth on or off, the way Jupyter, Vite
 * and Docker Desktop's dashboards do on localhost. With the web-auth plugin off every sign-in surface leaves with it: no sign-in screen, no Sign-out timer or Signed-in browsers in
 * Settings, no Pair a phone in the rail. `NOTRECODE_SCREENSHOTS=1` writes `plugins/web-auth/artifacts/`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* Effect.promise(() => page.screenshot({ path: path.join(directory, name), animations: 'disabled' }))
  })

describe('web: notrecode with sign-in off', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the loopback page opens straight into the app and shows no sign-in surface, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sign-in-off-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { builtin: { 'web-auth': { enabled: false } } } }))
          const bundle = path.join(yield* servedBundle, 'notre.mjs')
          const serve = yield* Effect.acquireRelease(startServe({ bundle, home, cwd: project, env: {} }), ({ child }) => child.kill().pipe(Effect.ignore))

          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []
          for (const viewport of viewports) {
            const page = yield* Effect.promise(() =>
              browser.newPage({
                viewport: { width: viewport.width, height: viewport.height },
                reducedMotion: 'reduce',
                hasTouch: viewport.touch === true,
                isMobile: viewport.touch === true,
              }),
            )
            page.on('pageerror', error => pageErrors.push(error.message))
            // The bare address `notre serve` printed: no link, no code, no request to approve.
            yield* Effect.promise(() => page.goto(serve.url))
            yield* seeAttached(page, '#connection[data-status="connected"]')
            assert.strictEqual(yield* Effect.promise(() => page.getByText('Sign in to NOTREcode').count()), 0, 'no sign-in screen')
            const kept = yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('notrecode.session')))
            assert.isNull(kept, 'nothing is kept: a reload asks the server again')
            yield* Effect.promise(() => page.mouse.move(0, 0))
            yield* shoot(page, `${viewport.name}-01-no-sign-in.png`)

            yield* openMenu(page, viewport)
            assert.strictEqual(yield* Effect.promise(() => page.getByRole('button', { name: 'Pair a phone' }).count()), 0, 'no Pair a phone: nobody signs in')
            yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
            yield* seeVisible(page, '[aria-label="Settings sections"]', 20_000)
            yield* Effect.promise(() => unfoldSettings(page))
            const sections = yield* Effect.promise(() => page.locator('[aria-label="Settings sections"]').innerText())
            for (const gone of ['Sign-out timer', 'Signed-in browsers']) assert.notInclude(sections, gone, `${gone} leaves with web-auth`)
            assert.include(sections, 'General')
            yield* shoot(page, `${viewport.name}-02-settings.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one served bundle (shared per run), a `notre serve` and two pages.
      180_000,
    )

    it.effect(
      'with web-auth on (the default) the loopback page still opens straight into the app, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-local-page-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
          const bundle = path.join(yield* servedBundle, 'notre.mjs')
          const serve = yield* Effect.acquireRelease(startServe({ bundle, home, cwd: project, env: {} }), ({ child }) => child.kill().pipe(Effect.ignore))

          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []
          for (const viewport of viewports) {
            const page = yield* Effect.promise(() =>
              browser.newPage({
                viewport: { width: viewport.width, height: viewport.height },
                reducedMotion: 'reduce',
                hasTouch: viewport.touch === true,
                isMobile: viewport.touch === true,
              }),
            )
            page.on('pageerror', error => pageErrors.push(error.message))
            yield* Effect.promise(() => page.goto(serve.url))
            yield* seeAttached(page, '#connection[data-status="connected"]')
            assert.strictEqual(yield* Effect.promise(() => page.getByText('Sign in to NOTREcode').count()), 0, 'no sign-in screen at this machine')
            const kept = yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('notrecode.session')))
            assert.isNull(kept, 'nothing is kept: a reload asks the server again')
            yield* Effect.promise(() => page.mouse.move(0, 0))
            yield* shoot(page, `${viewport.name}-03-local-page.png`)

            yield* openMenu(page, viewport)
            yield* Effect.promise(() => page.getByRole('button', { name: 'Settings', exact: true }).click())
            yield* seeVisible(page, '[aria-label="Settings sections"]', 20_000)
            yield* Effect.promise(() => unfoldSettings(page))
            const sections = yield* Effect.promise(() => page.locator('[aria-label="Settings sections"]').innerText())
            assert.include(sections, 'Signed-in browsers', 'web-auth stays on for other machines')
            yield* shoot(page, `${viewport.name}-04-local-settings.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one served bundle (shared per run), a `notre serve` and two pages.
      180_000,
    )
  })
})
