import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { fill, openSession, platform, pressKey, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The Spaces panel's media on the real dev app, at 1280 and 390 px (VISION §5.24: the panel used to have no preview and
 * no attach button).
 *
 * `spaces` is off by default, so this installation turns it on through `plugins.enable` (which enables `drafts` and
 * `artifacts` with it), creates a space and a page, and stores a video the page holds through `spaces.media.put` — all
 * through the app's own door, the operations the page's connection calls. Then, in a fresh page, the palette opens the
 * plugin-contributed panel: Attach stores a real PNG the browser picked (`spaces.media.put`), the row draws the read
 * handle's bytes (`naturalWidth` proves the route answered), the rendered preview draws the draft's Markdown and that
 * PNG, the video's `src` answers a `Range` request with a 206 slice, and Remove asks first, edits the line out and leaves
 * the bytes to the page.
 *
 * Screenshots under `apps/web/artifacts/spaces-media/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

const CreatedSpace = Schema.Struct({ space: Schema.Struct({ id: Schema.String, slug: Schema.String }) })

/** A small MP4: the `ftyp` box with a movie brand, which the artifact store sniffs as `video/mp4` and serves with `Range`. */
const mp4 = (): Uint8Array => {
  const bytes = new Uint8Array(4096)
  bytes.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32], 0)
  return bytes
}

/** The app's own door, as the page's connection calls it: the fixture is written through operations, never a fixture file. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/** Waits for an element to be drawn, bounded: a step that never arrives names its selector. */
const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

/** The palette, open and holding one row: a cold dev server answers the shortcut only once its shell is up. */
const paletteWith = (page: Page, row: { readonly query: string; readonly value: string }) =>
  Effect.gen(function* () {
    const selector = `#palette-list [data-value="${row.value}"]`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // ⌘K closes a sheet that is already open, so it is only pressed when the input is gone.
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', row.query)
      if (yield* attachedWithin(page, selector, 20_000)) return selector
    }
    yield* seeVisible(page, selector, 60_000)

    return selector
  })

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openSpaces = (page: Page) =>
  Effect.gen(function* () {
    const selector = yield* paletteWith(page, { query: 'Open Spaces', value: 'action:panel.open:spaces' })
    yield* Effect.promise(() => page.locator(selector).first().click())
    yield* seeVisible(page, '#spaces-panel', 60_000)
  })

/** A picture the browser drew and saved, and the file the panel's picker then chose: a real PNG, not a signature. */
const drawPng = (page: Page, path: Path.Path, dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const dataUrl = yield* Effect.promise(() =>
      page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 480
        canvas.height = 300
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('no 2d canvas')
        context.fillStyle = '#f4f6fb'
        context.fillRect(0, 0, 480, 300)
        context.fillStyle = '#1f2a44'
        context.font = 'bold 24px sans-serif'
        context.fillText('Launch plan', 24, 44)
        context.fillStyle = '#3b6fe0'
        for (const [index, height] of [180, 150, 160, 120, 90, 70].entries()) context.fillRect(40 + index * 70, 270 - height, 44, height)
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
        if (blob === null) throw new Error('no png')
        return await new Promise<string>(resolve => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.readAsDataURL(blob)
        })
      }),
    )
    const comma = dataUrl.indexOf(',')
    const bytes = Base64.decode(dataUrl.slice(comma + 1))
    if (bytes._tag === 'Failure') throw new Error('the browser drew a PNG this test could not decode')
    const file = path.join(dir, 'logo.png')
    yield* fs.writeFile(file, bytes.success)

    return file
  })

describe('Spaces panel: media', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'attach a PNG to a page, draw it and the video over the artifact route, preview the Markdown and remove the line',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-spaces-media-' })
          const { paths, open, openAt, pageErrors } = yield* openSession('[]')
          // The captures this order owns, next to the feature: written only under `NOTRECODE_SCREENSHOTS=1`.
          yield* fs.makeDirectory(`${paths.artifacts}/spaces-media`, { recursive: true })

          // One page: turn spaces on (with the drafts and artifacts stores it requires), make a space, a page and a video.
          const pngPath = yield* Effect.gen(function* () {
            const writer = yield* openAt(viewports[0]!, '/')
            yield* seeAttached(writer, '#connection[data-status="connected"]')
            const call = yield* door(writer)
            yield* call('plugins.enable', { id: 'spaces' })
            const space = yield* decode(CreatedSpace, yield* call('spaces.create', { title: 'Launch', scope: { kind: 'team' } }))
            yield* call('spaces.page.create', { space: space.space.slug, title: 'Plan', text: '## Plan\n\nShip the launch on Friday.\n' })
            // The video the page holds: `spaces.media.put` appends the line and holds the artifact for the page.
            yield* call('spaces.media.put', { page: 'launch/plan', base64: Base64.encode(mp4()), name: 'demo.mp4' })
            const drawn = yield* drawPng(writer, path, dir)
            yield* Effect.promise(() => writer.close())

            return drawn
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `spaces-media/${viewport.name}-${name}.png`)
            yield* openSpaces(page)
            yield* seeAttached(page, '[data-page-open="launch/plan"]')
            yield* Effect.promise(() => page.locator('[data-page-open="launch/plan"]').click())
            yield* seeVisible(page, '[data-spaces-page="launch/plan"]', 30_000)

            // The video landed with the page: one row, drawn as a player through the read handle.
            yield* seeVisible(page, '[data-media-video]', 30_000)
            const videoSrc = yield* Effect.promise(() => page.locator('[data-media-video]').first().getAttribute('src'))
            assert.isNotNull(videoSrc, 'the video row names the handle that serves it')
            assert.match(videoSrc, /\/artifacts\/sha256(%3A|:)[0-9a-f]+\?token=/)
            // `Range` is what a browser seeks with: the route answers a 2-byte slice with 206, not the whole file.
            const sliced = yield* Effect.promise(() => page.request.get(new URL(videoSrc, page.url()).href, { headers: { range: 'bytes=0-1' } }))
            assert.strictEqual(sliced.status(), 206)
            assert.match(String(sliced.headers()['content-range'] ?? ''), /^bytes 0-1\/\d+$/)
            yield* Effect.promise(() => page.locator('[data-page-media-sheet]').first().scrollIntoViewIfNeeded())
            yield* shoot('01-media')

            // Attach: the button opens the browser's picker, and the file it chose becomes one row with a thumbnail.
            const chooser = page.waitForEvent('filechooser')
            yield* Effect.promise(() => page.locator('[data-page-attach]').click())
            yield* Effect.promise(async () => (await chooser).setFiles(pngPath))
            yield* seeVisible(page, '[data-media-thumb]', 30_000)
            // The bytes really came down: a decoded image, not a broken `<img>`.
            const decoded = yield* Effect.promise(() =>
              page.evaluate(() => {
                const image = document.querySelector('[data-media-thumb]')
                return image instanceof HTMLImageElement && image.naturalWidth > 0
              }),
            )
            assert.isTrue(decoded, 'the thumbnail decodes: the artifact route served the bytes')
            // The panel scrolls inside its own tab, so the capture is scrolled to what it proves.
            yield* Effect.promise(() => page.locator('[data-page-media-sheet]').first().scrollIntoViewIfNeeded())
            yield* shoot('02-attached')

            // The rendered preview draws the draft's Markdown, and the media line draws its handle there too.
            yield* Effect.promise(() => page.locator('[data-page-preview-toggle]').click())
            yield* seeVisible(page, '[data-page-preview]', 30_000)
            yield* seeVisible(page, '[data-page-preview] h2', 30_000)
            const previewText = yield* Effect.promise(() => page.locator('[data-page-preview]').first().innerText())
            assert.include(previewText, 'Ship the launch on Friday.')
            const previewImage = yield* Effect.promise(() => page.locator('[data-preview-image]').first().getAttribute('src'))
            assert.isNotNull(previewImage, 'the preview draws the page media through its handle')
            assert.match(previewImage, /\/artifacts\/sha256(%3A|:)/)
            yield* Effect.promise(() => page.locator('[data-page-preview]').first().scrollIntoViewIfNeeded())
            yield* shoot('03-preview')
            yield* Effect.promise(() => page.locator('[data-page-preview-toggle]').click())

            // Remove asks first, in the page dialog; a yes edits the line out of the body, and the row goes with it.
            const row = page.locator('[data-media]').filter({ hasText: 'logo.png' })
            yield* Effect.promise(() => row.locator('[data-media-remove]').click())
            yield* seeVisible(page, '#page-dialog', 30_000)
            yield* shoot('04-remove-confirm')
            yield* Effect.promise(() => page.locator('#page-dialog-confirm').click())
            yield* Effect.promise(() => row.waitFor({ state: 'detached', timeout: 30_000 }))
            const body = yield* Effect.promise(() => page.locator('[data-page-text]').first().innerText())
            assert.notInclude(body, 'logo.png', 'the Markdown line that pointed at it is gone')
            assert.include(body, 'Ship the launch on Friday.', 'the rest of the page is untouched')
            // The video is another line, and stays: Remove is one media, not the sheet.
            yield* seeVisible(page, '[data-media-video]', 30_000)
            yield* shoot('05-removed')

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of palette, attach, preview and remove.
      240_000,
    )
  })
})
