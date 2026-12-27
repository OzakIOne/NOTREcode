import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * The Packs panel on the real dev app, at 1280 and 390 px: a pack saved under `<home>/packs` is listed beside the
 * built-in ones, Preview draws its item diff and writes nothing, Install asks once and only its Install now writes,
 * and Export hands back the setup as the string a person copies. The pack names one plugin every installation already
 * has, so the install it proves is real without reloading the profile under the page.
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** The pack the test saves before the page opens: one built-in plugin, so applying it changes no config. */
const proofPack = {
  format: 'notrecode.pack',
  schema: 2,
  name: 'proof-pack',
  description: 'A pack saved for this test: the models the installation already runs.',
  version: '0.1.0',
  plugins: [{ id: 'models' }],
}

/** Whether a selector matches nothing: an absence assertion cannot wait for what should never appear. */
const absent = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .count()
      .then(count => count === 0),
  )

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openPacks = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open Packs')
    const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:packs"]')
    yield* Effect.promise(() => row.waitFor({ timeout: 15_000 }))
    yield* Effect.promise(() => row.click())
    yield* seeAttached(page, '#packs-panel')
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** Brings a part of the panel into the view a screenshot captures: the panel scrolls inside the page's own pane. */
const scrollTo = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().scrollIntoViewIfNeeded())

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

describe('Packs panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists the known packs, previews a diff without writing, installs after the confirmation and exports the setup',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path

          for (const viewport of viewports)
            yield* Effect.scoped(
              Effect.gen(function* () {
                // One installation per viewport: installing records the pack (`<home>/packs/installed/proof-pack.json`), so a
                // second width on the same home would meet it already installed and find no Install to press. Each width
                // proves the same flow from the same fresh start.
                const { paths, open, pageErrors, home } = yield* openSession('[]')
                yield* fs.makeDirectory(path.join(home, 'packs'), { recursive: true })
                yield* fs.writeFileString(path.join(home, 'packs', 'proof-pack.json'), JSON.stringify(proofPack, null, 2))
                const page = yield* open(viewport)
                yield* openPacks(page)
                // The saved pack beside the built-in ones, each with where it comes from and what it holds.
                yield* seeAttached(page, '[data-pack="proof-pack"]')
                yield* seeText(page, '[data-pack="proof-pack"]', 'installation · v0.1.0 · applied')
                yield* seeAttached(page, '[data-pack="coding-default"]')
                yield* seeAttached(page, '[data-pack="multiplayer-server"]')

                // Preview draws the diff and asks nothing: no confirmation step, and nothing was written.
                yield* clickOn(page, '[data-pack="proof-pack"] [data-pack-action="preview"]')
                yield* seeAttached(page, '[data-plan="proof-pack"] [data-plan-item]')
                assert.isTrue(yield* absent(page, '[data-confirm="proof-pack"]'), 'a preview installs nothing')
                yield* paths.shoot(page, `packs-panel-${viewport.name}-01-preview.png`)

                // Install is a person's press: the step appears, and Cancel leaves nothing to run.
                yield* clickOn(page, '[data-pack="proof-pack"] [data-pack-action="install"]')
                yield* seeAttached(page, '[data-confirm="proof-pack"]')
                if (viewport.touch === true) yield* seeTouchTarget(page, '[data-confirm="proof-pack"] [data-action="confirm"]')
                yield* scrollTo(page, '[data-confirm="proof-pack"] [data-action="confirm"]')
                yield* paths.shoot(page, `packs-panel-${viewport.name}-02-confirm.png`)
                yield* clickOn(page, '[data-confirm="proof-pack"] [data-action="cancel"]')
                yield* Effect.promise(() => page.locator('[data-confirm="proof-pack"]').waitFor({ state: 'detached', timeout: 5_000 }))
                assert.isTrue(yield* absent(page, '#packs-notice'), 'cancelling installed nothing')

                // The confirmation's own press applies it, and the list is read again with the pack it recorded.
                yield* clickOn(page, '[data-pack="proof-pack"] [data-pack-action="install"]')
                yield* clickOn(page, '[data-confirm="proof-pack"] [data-action="confirm"]')
                yield* seeText(page, '#packs-notice', 'Installed proof-pack')
                yield* seeText(page, '[data-pack="proof-pack"]', 'installed from')

                // Export returns the document: the string a person copies or saves under <home>/packs.
                yield* fill(page, '#packs-export-name', 'packs-panel-proof')
                yield* clickOn(page, '[data-action="export"]')
                yield* seeAttached(page, '#packs-export-text')
                const document = yield* Effect.promise(() => page.locator('#packs-export-text').inputValue())
                assert.include(document, '"format": "notrecode.pack"', 'the export is a pack document')
                assert.include(document, '"name": "packs-panel-proof"', 'the export carries the name a person typed')
                assert.include(document, '"plugins"', 'the export carries the enabled plugins')
                yield* scrollTo(page, '#packs-export-text')
                yield* paths.shoot(page, `packs-panel-${viewport.name}-03-export.png`)
                if (viewport.touch === true) yield* seeTouchTarget(page, '[data-action="copy"]')
                assert.deepStrictEqual(pageErrors, [], `no page errors at ${viewport.name}`)
              }),
            )
        }).pipe(Effect.scoped),
      // Justified: one dev process and one Chromium per viewport, in turn, each on its own installation.
      120_000,
    )
  })
})
