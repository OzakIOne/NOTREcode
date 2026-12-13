import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Page } from '@playwright/test'
import { composerValue, openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * The empty thread (VISION §2.13 and §2.14): the first-run card is the empty page's one prompt, so no starter task is
 * drawn under it; dismissing it shows three tasks derived from the project (its README, package scripts, test files and
 * open TODOs), and picking one fills the composer without sending. Both widths, light and dark.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 720, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 720, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true },
]

/** A project with a README, a manifest with a test script, a lockfile, one TODO and one test file. */
const scratchProject = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'README.md'), '# Widget\n\nA widget that queues work.\n')
    yield* fs.writeFileString(path.join(root, 'package.json'), JSON.stringify({ name: 'widget', scripts: { test: 'vitest run' } }))
    yield* fs.writeFileString(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    yield* fs.writeFileString(path.join(root, 'src', 'queue.ts'), 'export const drain = 1\n// TODO: queue drains twice on restart\n')
    yield* fs.writeFileString(path.join(root, 'src', 'queue.test.ts'), 'test("drains", () => {})\n')
  })

const inside = (page: Page, selector: string, height: number) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    assert.isNotNull(box, selector)
    if (box === null) return
    assert.isAtLeast(box.y, 0, `${selector} starts inside the viewport`)
    assert.isAtMost(box.y + box.height, height, `${selector} ends inside the viewport (bottom ${box.y + box.height} of ${height})`)
  })

const hidden = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).evaluate(element => element.hasAttribute('hidden')))

describe('an empty thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the first-run card as the only prompt, then offers three starter tasks that fill the composer unsent, at 1280 and 390 px in light and dark',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-starters-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'widget')
          yield* fs.makeDirectory(home, { recursive: true })
          yield* scratchProject(project)
          const { paths, open, pageErrors } = yield* openSession('[]', {
            devArgs: ['--project', project],
            // Every profile variable is pinned under the scratch home: an inherited one would adopt the developer's logins.
            env: {
              HOME: home,
              CODEX_HOME: path.join(home, '.codex'),
              CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
              OPENCODE_CONFIG_DIR: path.join(home, '.config', 'opencode'),
              XDG_DATA_HOME: path.join(home, '.local', 'share'),
              PATH: process.env.PATH ?? '',
              // The starters are off by default (no suggestion row above a new composer): this session turns the plugin
              // on, which is how an owner gets the rows back.
              NOTRECODE_WEB_ENABLE: 'starters',
            },
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.locator('#onboarding [data-step]').first().waitFor({ timeout: 0 }))

            // One prompt at a time: the unfinished first run is the prompt, so no starter task is drawn under it.
            assert.isFalse(yield* hidden(page, '#onboarding'), 'the first-run card is on screen')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#onboarding [data-open="true"]').count()), 1, 'one setup step open')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="starters"]').count()), 0, 'no starter task under the card')
            yield* inside(page, '#message-draft', viewport.height)
            yield* paths.shoot(page, `starter-tasks-${viewport.name}-01-one-prompt.png`)

            // Dismissing the card leaves the empty page with its composer, and the project's three tasks appear.
            yield* Effect.promise(() => page.locator('#onboarding-skip').click())
            yield* Effect.promise(() => page.locator('[data-part="starters"]').waitFor({ timeout: 0 }))
            assert.isTrue(yield* hidden(page, '#onboarding'), 'the card is gone')
            const rows = yield* Effect.promise(() =>
              page
                .locator('[data-part="starters"] [data-starter]')
                .evaluateAll(elements => elements.map(element => ({ id: element.getAttribute('data-starter') ?? '', title: element.textContent ?? '' }))),
            )
            assert.deepStrictEqual(
              rows.map(row => row.id),
              ['run-tests', 'todo-src/queue.ts:2', 'explain-project'],
              'three tasks derived from the project, with the composer inside the window',
            )
            assert.match(rows[0]?.title ?? '', /Run the test suite/u)
            assert.match(rows[1]?.title ?? '', /queue\.ts/u)
            assert.match(rows[2]?.title ?? '', /Explain this project/u)
            yield* inside(page, '#message-draft', viewport.height)
            yield* paths.shoot(page, `starter-tasks-${viewport.name}-02-tasks.png`)

            // Picking one fills the composer with its prompt and sends nothing: the thread is still the empty draft.
            yield* Effect.promise(() => page.locator('[data-starter="todo-src/queue.ts:2"]').click())
            yield* Effect.promise(() =>
              page.waitForFunction(() => {
                const field = document.querySelector('#message-draft')
                // SAFETY: the selector is the composer's own textarea, drawn by `thread-view.ts`; a page without it fails the wait.
                return (field as HTMLTextAreaElement | null)?.value.includes('src/queue.ts:2') ?? false
              }),
            )
            const draft = yield* Effect.promise(() => composerValue(page.locator('#message-draft')))
            assert.include(draft, 'src/queue.ts:2')
            assert.include(draft, 'queue drains twice on restart')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-thread-empty="true"]').count()), 1, 'no thread was created')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#messages [data-part="tool"]').count()), 0, 'nothing was sent')
            yield* inside(page, '#message-draft', viewport.height)
            yield* paths.shoot(page, `starter-tasks-${viewport.name}-03-filled.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process and Chromium, four viewports of a real page on a loaded shared machine.
      180_000,
    )
  })
})
