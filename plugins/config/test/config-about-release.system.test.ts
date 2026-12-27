import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  behindCheckout,
  git,
  liveTimeout,
  openLiveSession,
  openSettings,
  platform,
  seeAttached,
  seeText,
  settingsTab,
  type Viewport,
} from '@notrecode/web-plugin/testing'

/**
 * Owner ask00047 on the real app: Settings › General › About names the version this installation runs with its commit and
 * release time, then the latest release it does not run with its link and its time, one plain state between them, and the
 * step that state names is pressable. Three checkouts the fixture builds say the three states: two revisions behind, up to
 * date, and a remote nobody fetched. The server's plugin-manager is pointed at them (`plugin-manager.updates`), so nothing
 * here reads or moves this repository; each fixture's remote is renamed to a GitHub URL because only a GitHub remote links
 * a commit (`repositoryUrl`).
 *
 * Screenshots under `plugins/config/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const artifacts = `${import.meta.dirname}/../artifacts`
const repository = 'https://github.com/astahmer/notrecode'

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const viewports: ReadonlyArray<Viewport> = [desktop, phone]

/** A checkout the fixture builds, with a GitHub remote so its commits link their page. */
const fixture = (incoming: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const checkout = yield* behindCheckout(incoming)
    yield* git(checkout, 'remote', 'set-url', 'origin', repository)

    return checkout
  })

describe('Settings > General > About', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'links the latest release and its time beside the installed ones, says which state it is in, and presses the step',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors, invoke } = yield* openLiveSession('[]', { artifacts })
          // The running server follows the fixture checkout from its next generation.
          const configure = (checkout: string) => invoke('plugins.configure', { id: 'plugin-manager', config: { updates: { checkout } } })

          /** Settings › General, as About draws it, once the form has read everything it shows. */
          const openAbout = (viewport: Viewport) =>
            Effect.gen(function* () {
              const page = yield* open(viewport)
              yield* openSettings(page, viewport)
              yield* settingsTab(page, 'General')
              // General names no count once read: it has read the settings when the count is no longer busy.
              yield* seeAttached(page, '[data-settings-section-panel="general"] #config-count[aria-busy="false"]')
              yield* seeAttached(page, '#config-version')
              yield* Effect.promise(() => page.locator('#config-version').scrollIntoViewIfNeeded())

              return page
            })

          // Two revisions the remote has and its checkout does not: the newest linked and dated, and the step named.
          const behind = yield* fixture(['feat(config): a change on main', 'fix(config): another one'])
          const latest = yield* git(behind, 'rev-parse', 'refs/remotes/origin/main')
          yield* configure(behind)
          for (const viewport of viewports) {
            const page = yield* openAbout(viewport)
            const shoot = (name: string) => paths.shoot(page, `config-${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#config-version-commit')
            yield* seeAttached(page, '#config-version-released')
            // The latest release reads as the installed commit does: the same 12 characters, its page, then its time.
            yield* seeAttached(page, '#config-version-latest')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#config-version-latest').getAttribute('href')), `${repository}/commit/${latest}`)
            yield* seeText(page, '#config-version-latest', latest.slice(0, 12))
            assert.match((yield* Effect.promise(() => page.locator('#config-version-latest-when').innerText())) ?? '', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u)
            yield* seeText(page, '#config-version-state', '2 new revisions for NOTREcode')
            yield* seeText(page, '#config-version-state', 'review in Update NOTREcode, then Update…')
            yield* shoot('09-about-latest')
            // The words the state names are the step: pressing them opens Update NOTREcode. A phone opens it in place of
            // Settings, so only the desktop page presses here.
            if (viewport.width >= desktop.width) {
              yield* Effect.promise(() => page.locator('#config-version-next').click())
              yield* seeAttached(page, '#update-headline')
              yield* seeText(page, '#update-headline', 'new revisions for notrecode')
            }
            yield* Effect.promise(() => page.close())
          }

          // Nothing newer on the remote: one state, and no second row naming the commit it already lists above.
          const current = yield* fixture([])
          yield* configure(current)
          const currentPage = yield* openAbout(desktop)
          yield* seeText(currentPage, '#config-version-state', 'Up to date with origin/main')
          assert.strictEqual(yield* Effect.promise(() => currentPage.locator('#config-version-latest').count()), 0)
          yield* paths.shoot(currentPage, 'config-desktop-10-about-up-to-date.png')
          yield* Effect.promise(() => currentPage.close())

          // A remote nobody fetched: the state says so, with the press that fetches it, and never reads as up to date.
          const unfetched = yield* fixture([])
          yield* git(unfetched, 'update-ref', '-d', 'refs/remotes/origin/main')
          yield* configure(unfetched)
          const unread = yield* openAbout(desktop)
          yield* seeText(unread, '#config-version-state', 'Not checked yet. origin/main is not fetched yet: Check for updates fetches it.')
          assert.strictEqual(yield* Effect.promise(() => unread.locator('#config-version-latest').count()), 0)
          yield* paths.shoot(unread, 'config-desktop-11-about-not-checked.png')
          yield* Effect.promise(() => unread.close())

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
