import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Page } from '@playwright/test'
import { count, engine, fill, openSession, platform, press, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * AT4 (plans/17): the clipboard tests above paste a synthetic `ClipboardEvent`, so they prove the handler and not the
 * path a person takes. This one writes a PNG to the browser's real clipboard and pastes it with the real key, so the
 * `paste` event, its `clipboardData.files` and the attachment chip are the browser's, not the test's.
 *
 * The clipboard is the engine's, and the three engines disagree about who may touch it (measured on Playwright 1.65.1,
 * macOS 26.5.1):
 *
 * - Chromium asks the page first: `grantPermissions(['clipboard-read', 'clipboard-write'])` is the setup, and the write
 *   and the read-back both work once granted.
 * - Firefox needs no grant — it writes and reads an image without one — but `grantPermissions` itself refuses both
 *   names (`Unknown permission: clipboard-read`), so asking would fail the test on a permission that does not exist.
 * - WebKit refuses the grant the same way, takes the write, and refuses a page's `navigator.clipboard.read()` ("not
 *   allowed by the user agent"): the paste is what proves the write landed there, and it carries the PNG as a File.
 *
 * `NOTRECODE_BROWSER=webkit|firefox` runs this file on either engine (`verification/src/checks/browser-engines.ts`);
 * Chromium stays the default.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const script = JSON.stringify(
  viewports.flatMap(() => [
    { toolCalls: [{ name: 'g2_hold', params: {} }] },
    { text: ['The held call finished.'] },
    { text: ['A blue chart titled build times, trending down.'] },
  ]),
)

/**
 * The one thing Chromium needs before a page may touch the clipboard. Firefox and WebKit refuse the permission name
 * itself, so nothing is granted there: asking would fail on a permission those engines have never had, and both write
 * the image without one.
 */
const grantClipboard = (page: Page) =>
  engine.name === 'chromium' ? Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write'])) : Effect.void

/**
 * A chart onto the real clipboard, as a screenshot copied from another app would be, and back off it to prove the
 * write landed: `navigator.clipboard.write` is what a page at `localhost` (a secure context) may do. The read-back is
 * the types the engine hands a page back, `undefined` where the engine refuses the read (WebKit): the paste below is
 * then what proves the write.
 */
const copyChart = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 300
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no 2d canvas')
      context.fillStyle = '#f4f6fb'
      context.fillRect(0, 0, 480, 300)
      context.fillStyle = '#1f2a44'
      context.font = 'bold 22px sans-serif'
      context.fillText('Build times', 24, 40)
      context.fillStyle = '#3b6fe0'
      for (const [index, height] of [180, 150, 160, 120, 90, 70].entries()) context.fillRect(40 + index * 70, 270 - height, 44, height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (blob === null) throw new Error('no png')
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      const held = await navigator.clipboard.read().then(
        items => items.flatMap(item => item.types),
        () => undefined,
      )
      return held
    }),
  )

/** The paste key of this platform: the engine fires the page's `paste` event with the clipboard's files. */
const pasteKey = globalThis.process?.platform === 'darwin' ? 'Meta+V' : 'Control+V'

const srcOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().getAttribute('src'))

describe('web: an image pasted from the real clipboard', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'paste an image during a running turn and send it as an artifact after the turn finishes',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-clipboard-' })
          const gate = path.join(scratch, 'release')
          const { paths, invoke, open, pageErrors } = yield* openSession(script, {
            env: { NOTRECODE_WEB_PLUGINS: `${import.meta.dirname}/fixtures/g2-held-tool.ts`, NOTRECODE_G2_GATE: gate },
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['g2.hold'] }] })
          for (const viewport of viewports) {
            if (yield* fs.exists(gate)) yield* fs.remove(gate)
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-clipboard-${name}.png`)

            // The grant is the setup on Chromium, and nothing on the two engines that refuse the permission name: what
            // this test puts on the clipboard is the write below, on every engine.
            yield* grantClipboard(page)
            const held = yield* copyChart(page)
            if (engine.name === 'webkit')
              assert.isUndefined(held, 'WebKit refuses a page its own clipboard read, so the paste below is the proof the write landed')
            else assert.deepStrictEqual(held, ['image/png'], `the real clipboard holds the PNG the test copied on ${engine.name}`)

            yield* fill(page, '#message-draft', `Hold the ${viewport.name} turn`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeVisible(page, '[data-part="calls-head"][data-status="running"]', 30_000)
            yield* fill(page, '#message-draft', 'What does this chart show?')
            yield* press(page, '#message-draft', pasteKey)
            // The handler's own read of the event: a real paste carries the image as a File, so the tray draws a thumb.
            yield* seeVisible(page, '#attachment-tray [data-part="pending-file"] img')
            assert.strictEqual(yield* count(page, '#attachment-tray [data-part="pending-file"]', ''), 1, 'one pasted image')
            // The tile draws the file itself (`blob:`) while its bytes are read, then the read's own address takes over.
            yield* seeVisible(page, '#attachment-tray [data-part="pending-file"] img[src^="data:"]')
            const pasted = yield* srcOf(page, '#attachment-tray [data-part="pending-file"] img')
            const name = (yield* Effect.promise(() => page.locator('#attachment-tray [data-part="pending-file"]').getAttribute('data-tip'))) ?? ''
            assert.isTrue((pasted ?? '').startsWith('data:image/png;base64,'), `the chip previews the pasted PNG, not text (${String(pasted?.slice(0, 40))})`)
            // A pasted image carries the engine's own file name, which says nothing: the chip counts it instead.
            assert.match(name, /^Image 1 · /u, 'the chip numbers the pasted picture and gives its size')
            yield* seeVisible(page, '[data-part="calls-head"][data-status="running"]')
            yield* shoot('01-composer')
            yield* fs.writeFileString(gate, 'release')
            yield* seeText(page, '#messages', 'The held call finished.')
            yield* seeVisible(page, '#send[aria-label="Send"]')

            yield* press(page, '#message-draft', 'Enter')
            // A paste names its picture in the draft (`@Image1`), so the message draws it there, among the words. The timeline
            // uses a transcoded thumbnail: open it to compare the original bytes from the artifact store.
            const sentImage = '#messages [data-turn="user"] [data-part="inline-image"]'
            yield* seeVisible(page, sentImage)
            yield* seeText(page, '#messages', 'A blue chart titled build times')
            assert.strictEqual(yield* count(page, '#attachment-tray [data-part="pending-file"]', ''), 0, 'the tray empties once sent')
            yield* shoot('02-timeline')
            yield* Effect.promise(() => page.locator(sentImage).click())
            // A transport page gets an artifact URL; a relay page can show a data thumbnail before the full read.
            const full = yield* Effect.promise(async () => {
              const source = await page.waitForFunction(
                original => {
                  const image = document.querySelector<HTMLImageElement>('img[data-gallery-image]')
                  if (image === null || !image.complete || image.naturalWidth === 0) return false
                  return image.src === original || /^https?:\/\//u.test(image.src) ? image.src : false
                },
                pasted,
                { timeout: 10_000 },
              )
              const url = await source.jsonValue()
              if (url === false || url.startsWith('data:')) return url
              // Do not put the artifact's signed read URL in assertion output.
              const response = await page.request.get(url, { timeout: 10_000 }).catch(() => {
                throw new Error('Could not read the PNG displayed in the gallery')
              })
              return response.ok() ? `data:image/png;base64,${(await response.body()).toString('base64')}` : false
            })
            assert.isTrue(full === pasted, 'the full artifact is the PNG that was pasted')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and the engine, then two viewports of a real clipboard write and a turn.
      120_000,
    )
  })
})
