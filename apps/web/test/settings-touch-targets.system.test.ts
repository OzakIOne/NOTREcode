import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { openSession, openSettings, platform, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'touch-desktop', width: 1280, height: 800, touch: true },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const selectors = ['#settings-expand', '#settings-as-tab', 'button[aria-label="Close settings"]']

describe('Settings header touch targets', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `Expand, Open as tab and Close are 44 px at ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors } = yield* openSession('[]')
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            const small: Array<{ selector: string; width: number; height: number }> = []
            for (const selector of selectors) {
              const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
              assert.isNotNull(box, `${selector} is drawn`)
              if (box !== null && (box.width < 44 || box.height < 44)) small.push({ selector, width: box.width, height: box.height })
            }
            assert.deepStrictEqual(small, [], 'every Settings header control is a 44 px target')
            assert.deepStrictEqual(pageErrors, [])
          }),
        { timeout: 120_000 },
      )
  })
})
