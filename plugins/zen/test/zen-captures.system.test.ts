import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { openSession, platform, type Viewport, waitStep, writeScreenshotReported } from '@notrecode/web-testing'

type Page = Effect.Success<ReturnType<Effect.Success<ReturnType<typeof openSession>>['openAt']>>

/**
 * Reproducible 390x844 screenshot captures for both Zen (`/?zen=1`) and Full (`/?full=1`) phone modes.
 *
 * `NOTRECODE_SCREENSHOTS=1 NOTRECODE_HEAVY_QUEUE=off pnpm exec vitest run --project system plugins/zen/test/zen-captures.system.test.ts`
 * writes the WebP captures under `plugins/zen/artifacts/`. A normal run verifies every captured view renders without
 * page errors or horizontal overflow without writing files.
 */
const phoneDark: Viewport = { name: 'zen-capture-dark', width: 390, height: 844, colorScheme: 'dark', touch: true }
const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    assert.isAtMost(overflow, 0, `${name}: horizontal overflow (${overflow} px)`)
    if (!screenshots) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: false, animations: 'disabled' }))
    yield* writeScreenshotReported({ file: path.join(directory, name), bytes })
  })

describe('Zen and Full phone screenshot captures', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'captures Zen tabs, thread chat (dark & light), code reader, empty states, and Full mobile shell at 390x844',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
          const scriptedReply = [
            '### Cart tax summary\n\n',
            'Each line already included its tax, so the subtotal was taxed twice.\n\n',
            '- Updated `cartTotal` to sum net prices before calling `taxOf(net)`.\n',
            '- Verified 14 unit tests pass.\n',
          ]
          const { openAt, pageErrors, invoke } = yield* openSession(JSON.stringify([{ text: scriptedReply }, { fail: 'rate-limited' }]), {
            devArgs: ['--project', repoRoot],
          })

          // Ensure optional plugins (Reviews, PR Steward, Portals) are enabled and register the repo as a project.
          yield* invoke('plugins.enable', { id: 'reviews' }).pipe(Effect.ignore)
          yield* invoke('plugins.enable', { id: 'pr-steward' }).pipe(Effect.ignore)
          yield* invoke('plugins.enable', { id: 'portals' }).pipe(Effect.ignore)
          yield* invoke('projects.add', { path: repoRoot }).pipe(Effect.ignore)

          const page = yield* openAt(phoneDark, '/?zen=1')
          yield* waitStep({ page, step: 'Zen mounts', locator: page.locator('[data-zen]') })
          yield* waitStep({ page, step: 'Zen settings tab ready', locator: page.locator('#zen-tab-settings') })

          // Ensure dark theme and clean 5-tab dock first.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-settings').click()
            await page.locator('[data-zen-theme-mode="dark"]').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('[data-zen-theme-mode="dark"]').click()
          })
          yield* shoot(page, 'zen-11-settings.png')

          // Usage / Quota tab.
          if ((yield* Effect.promise(() => page.locator('#zen-tab-usage').count())) > 0) {
            yield* Effect.promise(async () => {
              await page.locator('#zen-tab-usage').click()
              await page.locator('#zen-tab-usage[aria-current="true"]').waitFor({ timeout: 10_000 })
              await page.locator('#zen-refresh-usage').waitFor({ state: 'visible', timeout: 15_000 })
            })
            yield* shoot(page, 'zen-10-usage.png')
          }

          // Search tab.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-search').click()
            await page.locator('#zen-search-tab-input').waitFor({ state: 'visible', timeout: 10_000 })
          })
          yield* shoot(page, 'zen-07-search.png')

          // Projects tab + Project detail.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-projects').click()
            await page.locator('#zen-tab-projects[aria-current="true"]').waitFor({ timeout: 10_000 })
            await page.locator('[data-zen-project-card]').first().waitFor({ state: 'visible', timeout: 15_000 })
          })
          yield* shoot(page, 'zen-02-projects.png')

          yield* Effect.promise(async () => {
            await page.locator('[data-zen-project-card]').first().click()
            await page.locator('#zen-project-back, [data-zen-project-jump]').first().waitFor({ state: 'visible', timeout: 15_000 })
          })
          yield* shoot(page, 'zen-03-project-detail.png')

          // New thread with pickers visible.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-threads').click()
            await page.locator('#zen-tab-threads[aria-current="true"]').waitFor({ timeout: 10_000 })
            await page.locator('#zen-new-fab').click()
            await page.locator('#zen-input').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#zen-project-btn').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#zen-project-btn').click()
            await page
              .locator('[data-zen-project-pick]')
              .first()
              .waitFor({ state: 'visible', timeout: 5_000 })
              .catch(() => undefined)
          })
          yield* shoot(page, 'zen-04-new-thread.png')

          // Pick the zen-screens project so diff and preview header actions appear, then send prompt -> Thread chat (dark).
          yield* Effect.promise(async () => {
            const projectChip = page.locator('#zen-empty button', { hasText: 'zen-screens' }).first()
            if ((await projectChip.count()) > 0) {
              await projectChip.click()
            } else {
              await page.locator('#zen-project-btn').click()
            }
            await page.locator('#zen-input').fill('The cart total is too high, I think tax is added twice, can you check?')
            await page.locator('#zen-send-btn').click()
            await page.getByText('Cart tax summary').first().waitFor({ state: 'visible', timeout: 30_000 })
            await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined))
          })
          yield* shoot(page, 'zen-05-chat-dark.png')

          const threadId = new URL(page.url()).searchParams.get('thread')
          assert.isNotNull(threadId, 'thread id present after sending')

          // Code reader / diff screen from thread header.
          if ((yield* Effect.promise(() => page.locator('#zen-diff-btn').count())) > 0) {
            yield* Effect.promise(async () => {
              await page.locator('#zen-diff-btn').click()
              await page.locator('#zen-diff-pane').waitFor({ state: 'visible', timeout: 10_000 })
              await page
                .getByText('Loading changes…')
                .waitFor({ state: 'hidden', timeout: 15_000 })
                .catch(() => undefined)
            })
            yield* shoot(page, 'zen-12-code-reader.png')
            const filterOverflow = yield* Effect.promise(async () => {
              await page.locator('[data-zen-reader-mode="files"]').click()
              await page.locator('#zen-reader-files-filter').waitFor({ state: 'visible', timeout: 10_000 })
              const overflow = await page.evaluate(() => {
                const box = document.querySelector('#zen-reader-files-filter')?.parentElement?.getBoundingClientRect()
                return box === undefined ? Number.POSITIVE_INFINITY : box.right - document.documentElement.clientWidth
              })
              await page.locator('[data-zen-reader-mode="code"]').click()
              return overflow
            })
            assert.isAtMost(filterOverflow, 0, 'the file filter of the diff stays inside the screen')
            yield* Effect.promise(async () => {
              await page.locator('#zen-diff-close').click()
              await page.locator('#zen-diff-pane').waitFor({ state: 'hidden', timeout: 10_000 })
            })
          }

          // Empty state: Preview with no dev server running.
          if ((yield* Effect.promise(() => page.locator('#zen-preview-btn').count())) > 0) {
            yield* Effect.promise(async () => {
              await page.locator('#zen-preview-btn').click()
              await page.locator('#zen-preview-pane').waitFor({ state: 'visible', timeout: 10_000 })
              await page
                .locator('#zen-preview-start-dev, iframe')
                .first()
                .waitFor({ state: 'visible', timeout: 10_000 })
                .catch(() => undefined)
            })
            yield* shoot(page, 'zen-13-empty-no-preview.png')
            yield* Effect.promise(async () => {
              await page.locator('#zen-preview-close').click()
              await page.locator('#zen-preview-pane').waitFor({ state: 'hidden', timeout: 10_000 })
            })
          }

          // Populated Threads list (back from thread).
          yield* Effect.promise(async () => {
            await page.locator('#zen-back-btn').click()
            await page.locator('[data-zen-thread-row]').first().waitFor({ state: 'visible', timeout: 15_000 })
          })
          yield* shoot(page, 'zen-01-threads.png')
          yield* Effect.promise(async () => {
            await page.locator('[data-zen-menu="sort"]').click()
            await page.locator('#zen-threads-sheet').waitFor({ state: 'visible', timeout: 10_000 })
          })
          yield* shoot(page, 'zen-16-sort-sheet.png')
          yield* Effect.promise(async () => {
            await page.locator('#zen-sheet-close').click()
            await page.locator('#zen-threads-sheet').waitFor({ state: 'detached', timeout: 10_000 })
          })

          // Enable Review tab temporarily to capture Review & PRs tabs.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-settings').click()
            await page.locator('[data-zen-pref="zen.tab.review"]').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('[data-zen-pref="zen.tab.review"]').click()
            await page.locator('#zen-tab-review').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#zen-tab-review').click()
            await page.locator('#zen-refresh-review').waitFor({ state: 'visible', timeout: 15_000 })
            await page.locator('[data-zen-review-calm], [data-zen-review-row]').first().waitFor({ state: 'visible', timeout: 10_000 })
          })
          yield* shoot(page, 'zen-14-empty-nothing-to-review.png')
          yield* shoot(page, 'zen-08-review.png')

          if ((yield* Effect.promise(() => page.locator('#zen-tab-prs').count())) > 0) {
            yield* Effect.promise(async () => {
              await page.locator('#zen-tab-prs').click()
              await page.locator('#zen-refresh-prs').waitFor({ state: 'visible', timeout: 15_000 })
            })
            yield* shoot(page, 'zen-09-prs.png')
          }

          // Switch to Light theme -> re-open thread for light chat screenshot.
          yield* Effect.promise(async () => {
            await page.locator('#zen-tab-settings').click()
            await page.locator('[data-zen-pref="zen.tab.review"]').click()
            await page.locator('[data-zen-theme-mode="light"]').click()
            await page.locator('#zen-tab-threads').click()
            await page.locator('[data-zen-thread-row]').first().click()
            await page.getByText('Cart tax summary').first().waitFor({ state: 'visible', timeout: 15_000 })
          })
          yield* shoot(page, 'zen-06-chat-light.png')

          // Switch back to Dark theme -> send second prompt to trigger rate-limited / quota-full state.
          yield* Effect.promise(async () => {
            await page.locator('#zen-back-btn').click()
            await page.locator('#zen-tab-settings').click()
            await page.locator('[data-zen-theme-mode="dark"]').click()
            await page.locator('#zen-tab-threads').click()
            await page.locator('[data-zen-thread-row]').first().click()
            await page.locator('#zen-input').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#zen-input').fill('Also show the tax rate next to it')
            await page.locator('#zen-send-btn').click()
            await page
              .locator('[data-zen-error], [data-zen-quota-banner]')
              .first()
              .waitFor({ state: 'visible', timeout: 20_000 })
              .catch(() => undefined)
            await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined))
          })
          yield* shoot(page, 'zen-15-empty-quota-full.png')

          // Switch to Full phone shell -> capture thread view, More drawer with Zen row, and phone nav.
          yield* Effect.promise(async () => {
            await page.locator('#zen-full-btn').click()
            await page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 15_000 })
            await page.locator('#phone-nav').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#thread-title').waitFor({ state: 'visible', timeout: 15_000 })
            await page.getByText('Cart tax summary').first().waitFor({ state: 'visible', timeout: 15_000 })
          })
          yield* shoot(page, 'full-01-thread.png')

          yield* Effect.promise(async () => {
            await page.locator('#open-sidebar').click()
            await page.locator('[data-sidebar="open"]').waitFor({ timeout: 5_000 })
            await page.locator('#sidebar #zen-mode').waitFor({ state: 'visible', timeout: 10_000 })
            await page.locator('#sidebar #zen-mode').scrollIntoViewIfNeeded()
          })
          yield* shoot(page, 'full-02-more-drawer.png')

          yield* Effect.promise(async () => {
            await page.keyboard.press('Escape')
            await page.locator('[data-sidebar="closed"]').waitFor({ timeout: 5_000 })
            await page.locator('#phone-nav-threads').click()
            await page.locator('#thread-list').waitFor({ state: 'visible', timeout: 10_000 })
          })
          yield* shoot(page, 'full-03-phone-nav.png')

          assert.deepStrictEqual(pageErrors, [], 'no page errors during captures')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
