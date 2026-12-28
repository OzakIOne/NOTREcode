import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { fill, openSession, openSettings, platform, press, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Traces on a phone: the span tree indents by 8 px per level, keeps every duration flush right, and never
 * asks for a sideways pan at 390 px, where the flat waterfall of a deep trace used to run off the screen. The tree is a
 * real turn's trace, so the levels and the span count come from the kernel, not from a fixture.
 */

const phoneViewport: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** The same width with the dark theme, and a wide screen: the other two frames the tree is proved in. */
const phoneDark: Viewport = { name: 'phone-dark', width: 390, height: 844, touch: true, colorScheme: 'dark' }
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const script = JSON.stringify([{ text: ['Traced.'], usage: { inputTokens: 120, outputTokens: 8 } }])

/** What one drawn span row measures at this viewport, read from the page. */
interface Row {
  readonly depth: number
  /** The name cell's left padding, in px: the tree's own indent. */
  readonly indent: number
  /** How far the duration sits from the row's right edge, in px. */
  readonly rightGap: number
  readonly fold: boolean
}

interface Measured {
  readonly rows: ReadonlyArray<Row>
  /** `scrollWidth - clientWidth` of the tree, the section and the page: a positive number is a sideways pan. */
  readonly treeOverflow: number
  readonly sectionOverflow: number
  readonly pageOverflow: number
}

describe('web: traces on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a deep trace at 390 px indents 8 px per level, right-aligns its durations and never pans sideways',
      () =>
        Effect.gen(function* () {
          // Off by default: the session starts with tracing on, so the first turn is recorded whatever the host's speed.
          const { paths, open, pageErrors } = yield* openSession(script, { env: { NOTRECODE_WEB_ENABLE: 'tracing' } })
          const fs = yield* FileSystem.FileSystem
          // The captures this order owns, next to the feature: written only under `NOTRECODE_SCREENSHOTS=1`.
          yield* fs.makeDirectory(`${paths.artifacts}/traces`, { recursive: true })
          const page = yield* open(phoneViewport)
          const shoot = (name: string) => paths.shoot(page, `traces/${name}`)

          yield* fill(page, '#message-draft', 'Trace this turn')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Traced.')

          yield* openSettings(page, phoneViewport)
          yield* settingsTab(page, 'Traces')
          const row = page.locator('#traces-list button:not([data-run=""])').first()
          // Spans are written by a background fiber after the call ends: refresh until the turn's trace is stored.
          yield* Effect.promise(async () => {
            for (let attempt = 0; attempt < 20; attempt++) {
              await page.getByRole('button', { name: 'Refresh', exact: true }).click()
              if (
                await row.waitFor({ state: 'attached', timeout: 500 }).then(
                  () => true,
                  () => false,
                )
              )
                return
            }
            throw new Error('no stored trace of a run after 20 refreshes')
          })
          yield* Effect.promise(() => row.click())
          yield* seeAttached(page, '#trace-spans')
          yield* shoot('tree-phone-01-open.png')

          const measure = () =>
            Effect.promise(() =>
              page.evaluate((): Measured => {
                const tree = document.querySelector<HTMLElement>('#trace-spans')
                const section = document.querySelector<HTMLElement>('#traces')
                const rows = [...document.querySelectorAll<HTMLElement>('#trace-spans li[data-span]')].map((element): Row => {
                  const box = element.getBoundingClientRect()
                  const name = element.querySelector<HTMLElement>('[data-span-cell]')
                  const duration = element.querySelector<HTMLElement>('[data-span-ms]')
                  return {
                    depth: Number(element.dataset['depth'] ?? '0'),
                    indent: name === null ? 0 : Number.parseFloat(getComputedStyle(name).paddingLeft),
                    rightGap: duration === null ? 0 : Math.round(box.right - duration.getBoundingClientRect().right),
                    fold: element.querySelector('[data-span-fold]') !== null,
                  }
                })
                return {
                  rows,
                  treeOverflow: (tree?.scrollWidth ?? 0) - (tree?.clientWidth ?? 0),
                  sectionOverflow: (section?.scrollWidth ?? 0) - (section?.clientWidth ?? 0),
                  pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                }
              }),
            )

          const opened = yield* measure()
          assert.isAtLeast(opened.rows.length, 2, 'the turn stored a nested trace')
          const deepest = Math.max(...opened.rows.map(entry => entry.depth))
          assert.isAtLeast(deepest, 2, 'the tree has levels to indent')
          for (const entry of opened.rows) {
            // 8 px a level, and past eight levels the same offset: the tree keeps its room for the span's name.
            assert.strictEqual(entry.indent, Math.min(entry.depth, 8) * 8, `depth ${entry.depth} indents 8 px per level`)
            assert.isAtMost(entry.rightGap, 1, `depth ${entry.depth} keeps its duration flush right`)
          }
          assert.isAtMost(opened.treeOverflow, 0, 'the span tree does not pan sideways')
          assert.isAtMost(opened.sectionOverflow, 0, 'the Traces section does not pan sideways')
          assert.isAtMost(opened.pageOverflow, 0, 'the page does not pan sideways')

          // One control folds every branch off the slowest path: the deep trace becomes the path it was opened for.
          const folded = page.locator('#trace-fold-branches')
          assert.strictEqual(yield* Effect.promise(() => folded.count()), 1, 'a trace with branches offers the fold')
          yield* Effect.promise(() => folded.click())
          const compact = yield* measure()
          assert.isBelow(compact.rows.length, opened.rows.length, 'folding the branches draws fewer spans')
          assert.isAtLeast(compact.rows.length, 1, 'the slowest path stays open')
          assert.isAtMost(compact.treeOverflow, 0, 'the folded tree does not pan sideways either')
          yield* shoot('tree-phone-02-folded.png')

          // Opening a row put the trace in the address bar, which is how a link names it. A panel writes it under its own id.
          const traced = [...new URL(page.url()).searchParams].find(([name]) => /^p\.tracing\.(?:p\d+\.)?trace$/u.test(name))?.[1] ?? ''
          assert.notStrictEqual(traced, '', 'the address names the open trace')
          const origin = new URL(page.url()).origin
          yield* Effect.promise(() => page.close())

          // The same stored trace at the two other frames the feature is proved in: a phone in the dark, and a desktop.
          // A link names it (`?settings=plugin:traces&p.tracing.trace=…`), so a fresh page lands on its span tree instead of the newest list.
          for (const viewport of [phoneDark, desktop] as const) {
            const other = yield* open(viewport)
            yield* Effect.promise(() => other.goto(`${origin}/?settings=plugin:traces&p.tracing.trace=${encodeURIComponent(traced)}`))
            // A link opens Settings before the page has read `web.settingsOpensIn`, so it lands in the Settings tab, the
            // default since fa6801be4, not the dialog this session asks for later. A phone lands on the section list: the
            // section itself opens on a tap of its row.
            yield* Effect.promise(async () => {
              const row = other.locator('#settings-sections-island').getByRole('tab', { name: 'Traces', exact: true })
              await row.waitFor({ state: 'visible', timeout: 30_000 })
              await row.click()
            })
            yield* seeAttached(other, '#trace-spans')
            yield* paths.shoot(other, `traces/tree-${viewport.name}-03-open.png`)
            yield* Effect.promise(() => other.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then a turn, a stored trace and three frames of it.
      90_000,
    )
  })
})
