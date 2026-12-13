import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, openThreads, platform, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * A thread row at 390 px (visual council r3, plans/17 FT1): a seat read the row's ✓ and ⋯ as about 24 px, under a thumb's
 * 44, and saw the second line ("app", a machine's name) start under the state glyph while the title starts after it, so two
 * kinds of row read as two components. Measured 2026-12-11: both icons were already 44 × 44 on a phone (the list's
 * phoneTargets), which this guards; the second line now starts at the title's left edge (it started 22 px left of it).
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

const Created = Schema.Struct({ id: Schema.String })

/** One thread in a folder, with one message so it is a row and not a draft, through the app's own operations. */
const seed = (page: Page, project: string) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    const created = yield* invokeOperation({ server, token, operation: 'threads.create', input: { title: 'Measure the row', project } }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Created))),
    )
    yield* invokeOperation({ server, token, operation: 'messages.send', input: { thread: created.id, parts: [{ _tag: 'Text', text: 'Measure the row' }] } })

    return created.id
  })

const boxOf = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    assert.isNotNull(box, `${selector} is drawn`)
    return box ?? { x: 0, y: 0, width: 0, height: 0 }
  })

describe('a thread row on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'gives ✓ and ⋯ a 44 px target without growing the row, and starts the second line at the title',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-row-targets-' }), 'app')
          yield* fs.makeDirectory(project, { recursive: true })
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(phone)
          yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 0 }))
          const id = yield* seed(page, project)
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 0 }))
          yield* openThreads(page, phone)
          const row = `#threads [data-thread="${id}"]`
          yield* seeVisible(page, `${row} [data-part="row-activity"]`, 30_000)

          for (const target of [`[data-row-done="${id}"]`, `[data-row-actions="${id}"]`]) {
            const box = yield* boxOf(page, target)
            assert.isAtLeast(Math.round(box.width), 44, `${target} is 44 px wide on a phone`)
            assert.isAtLeast(Math.round(box.height), 44, `${target} is 44 px tall on a phone`)
          }
          const rowBox = yield* boxOf(page, row)
          assert.isBelow(Math.round(rowBox.height), 64, 'the row keeps its height: the targets give back what they grew')

          const title = yield* boxOf(page, `${row} [data-part="row-title"]`)
          const second = yield* boxOf(page, `${row} [data-part="row-activity"]`)
          assert.approximately(second.x, title.x, 1, 'the second line starts at the title, not under the glyph')
          yield* paths.shoot(page, 'thread-row-targets-phone.png')

          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one reload at 390 px.
      180_000,
    )
  })
})
