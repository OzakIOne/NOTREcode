import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * The timeline's Markdown in a real browser: a code block hands over its code and says so, and a six-column table
 * scrolls inside its own frame instead of pushing the page sideways. Captures under `apps/web/artifacts/markdown/` with
 * `NOTRECODE_SCREENSHOTS=1`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const code = 'const answer = 42\nconsole.log(answer)'
const table = [
  '| Step | Command | Expected output | Duration | Exit code | Owner |',
  '| :--- | :--- | :--- | ---: | ---: | :--- |',
  '| install | pnpm install --frozen-lockfile | the workspace is installed | 12s | 0 | the runner |',
  '| typecheck | node --run typecheck | four checkers agree | 41s | 0 | the runner |',
  '| land | node --run land | the revision is on main | 3m 20s | 0 | whoever owns it |',
].join('\n')

const turns = [{ text: ['```ts\n' + code + '\n```'] }, { text: [table] }]
const composer = '#message-draft'
const copy = '[data-copy-code]'

describe('Markdown code blocks and tables in the web app', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'copies a code block’s own text and keeps a six-column table inside a 390 px page',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([...turns, ...turns]), { devArgs: ['--default-model', 'scripted/default'] })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            // Chromium asks before a page writes the clipboard: localhost is a secure context, so granting it is the setup.
            yield* Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write']))
            const send = (text: string) => fill(page, composer, text).pipe(Effect.andThen(press(page, composer, 'Enter')))
            const complete = () => Effect.promise(() => page.locator('#run-state[data-state="completed"]').waitFor({ state: 'attached', timeout: 15_000 }))

            // A code block offers its copy beside the code, hands over the code alone (never the fence) and announces it.
            yield* send('Write the snippet')
            yield* seeAttached(page, `[data-turn="agent"] pre[data-language="ts"] code`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(copy).count()), 1, 'a code block draws one copy button')
            yield* seeText(page, `button${copy}`, 'Copy')
            // Measured in one page task: the timeline redraws while the turn streams, and a box read through a handle the
            // redraw just detached is null even though the button stays on screen.
            const box = yield* Effect.promise(() =>
              page
                .waitForFunction(selector => {
                  const rect = document.querySelector(selector)?.getBoundingClientRect()
                  return rect !== undefined && rect.width > 0 && rect.height > 0 ? { width: rect.width, height: rect.height } : null
                }, copy)
                .then(drawn => drawn.jsonValue()),
            )
            assert.isNotNull(box, 'the copy button is drawn')
            if (viewport.touch === true) assert.isAtLeast(Math.min(box.width, box.height), 44, 'a finger gets a 44 px target')
            yield* paths.shoot(page, `markdown/${viewport.name}-01-code.png`)

            yield* Effect.promise(() => page.locator(copy).first().click())
            assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => navigator.clipboard.readText())), code, 'the clipboard holds the code alone')
            yield* seeText(page, '[data-copy-status]', 'Copied')
            yield* seeText(page, `button${copy}`, 'Copied')
            yield* paths.shoot(page, `markdown/${viewport.name}-02-copied.png`)

            // Only the button copies: a click on the code itself is how a person selects the part they want.
            yield* Effect.promise(() => page.evaluate(() => navigator.clipboard.writeText('untouched')))
            yield* Effect.promise(() => page.locator('[data-markdown-code] pre code').first().click())
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => navigator.clipboard.readText())),
              'untouched',
              'a click on the code leaves the clipboard alone',
            )
            yield* complete()

            // A wide table scrolls in its own frame: the page does not widen, and the frame carries the fade at its edge.
            yield* send('Show the table')
            yield* seeAttached(page, '[data-markdown-table="scroll"]')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-markdown-table-frame]').count()),
              1,
              'the scrolling table sits in a frame that fades its edge',
            )
            const fitted = yield* Effect.promise(() =>
              page.evaluate(() => ({
                page: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
                frame: document.querySelector('[data-markdown-table="scroll"]'),
                fade: getComputedStyle(document.querySelector('[data-markdown-table-frame]') ?? document.body, '::after').backgroundImage,
              })),
            )
            assert.isTrue(fitted.page, 'the table stays inside the page')
            if (viewport.touch === true) {
              assert.isAbove(
                yield* Effect.promise(() => page.locator('[data-markdown-table="scroll"]').evaluate(element => element.scrollWidth - element.clientWidth)),
                0,
                'a phone scrolls the table sideways instead of squeezing its columns',
              )
            }
            assert.include(fitted.fade, 'gradient', 'the frame fades its scrolled edge')
            yield* paths.shoot(page, `markdown/${viewport.name}-03-table.png`)
            yield* complete()
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      // A real kernel and Chromium, a cold Vite dependency scan and four scripted turns.
      120_000,
    )
  })
})
