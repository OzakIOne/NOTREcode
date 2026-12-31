import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { fill, openSession, platform, pressKey, seeAttached, type Viewport, writeScreenshotReported } from '@notrecode/web-testing'

/**
 * The Media panel on the real dev app, at 1280 and 390 px (owner round 43): every picture a thread's messages carry or
 * name, by day, opened from the palette's Open all media. The messages are sent by the CLI on this session's home: one
 * with a before/after pair of screenshots, one that only names an image in the thread's workspace. The browser proves:
 * - the pair is one tile and the named image is read through fs.readImage into its own tile;
 * - the viewer shows the pair side by side and names the turn, the sender and the time;
 * - Jump to message opens the thread on that message.
 *
 * Evidence: `plugins/artifacts/artifacts/media-*.png`, refreshed with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const cli = `${import.meta.dirname}/../../cli/src/main.ts`

/** A 60×120 mock phone capture. */
const picture =
  'iVBORw0KGgoAAAANSUhEUgAAADwAAAB4CAIAAAAhVwZfAAAAjUlEQVR42u3XoQkAIBRFUccwGMVkNBgcwf3nMRp/FOHAG+CkBze1Pr9bgoaGhoaGhoaGDtC51O8GDQ0NDQ0NHaHH2m8HDQ0NDQ0NDQ0NLQKgoaGFLTQ0NDQ0NDQ0NLQah4aGVuN+GhoaGhoaGhoaWo0rF2hoaD8NDQ0NDQ0NDQ0NrcahoaGhoaGhoaHvDn7tche0SJUqAAAAAElFTkSuQmCC'

/** The after capture: other bytes, so the pair is two artifacts and not one sent twice. */
const secondPicture =
  'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABCUlEQVR42u3ZsQ2AIBRFUWagNFaE0sIBGMLaSRiC6ZzIGbAQQk5yJ+AU5n1DKqcWLngCwAIswAIswAIswIC1DHDM+w9tR9aQAAMGDBgwYG8NWIAFWIABAwYMGHAPcKm3vgUYMGDAgAEDBgwYsAALMGCXLJcswIABAwYMWIDld6GZBBgwYMCAAQMGDBiwAAswYMCAnSqdKgEDFmABFmCZSWYSYMCAAQMGDBiwAAMGDBgwYMCAnSqdKgVYgAVYgAGbSWYSYMCAAaMCLMCAAQMGDBgwYMCA5RYtwAIMGDBgwIDNJDMJsB0s32AB1mTA19NmCDBgwIABAwYMGDBgwIDtYDsYMGDAgL31mF5CWfncIMSBpwAAAABJRU5ErkJggg=='

/** The before capture, 160×100. */
const firstPicture =
  'iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAABCUlEQVR42u3ZoQ2AMBRF0U5RgaioQhAUsgqB7jgMyzCdAQRtmpPcCXoEeZ9wrbsmLngCwAIswAIswAIswIA1DfAWlx86UlaXAAMGDBgwYG8NWIAFWIABAwYMGPAb4Luc+hZgwIABAwYMGDBgwAIswIBdslyyAAMGDBgwYAGW34VmEmDAgAEDBgwYMGDAAizAgAEDdqp0qgQMWIAFWIBlJplJgAEDBgwYMGDAAgwYMGDAgAEDdqp0qhRgARZgAQZsJplJgAEDBowKsAADBgwYMGDAgAEDllu0AAswYMCAAQM2k8wkwHawfIMFWIMBP7WOEGDAgAEDBgwYMGDAgAHbwXYwYMCAAXvrPjV/bv5GnGOLKAAAAABJRU5ErkJggg=='

/** What the seed sends: a text part, and the files attached to it. */
type SendInput = {
  readonly parts: ReadonlyArray<{ readonly _tag: 'Text'; readonly text: string }>
  readonly attachments?: ReadonlyArray<{ readonly base64: string; readonly name: string }>
}

const Id = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

const notre = (options: { readonly home: string; readonly project: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [code, stdout, stderr] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cli, ...options.args], {
            cwd: options.project,
            env: { HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_PROJECT: options.project, NOTRECODE_OPEN: '0' },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        return yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )
      }),
    )
    if (Number(code) !== 0) return yield* Effect.die(new Error(`notre ${options.args.join(' ')} exited ${Number(code)}: ${stderr}`))
    return yield* Schema.decodeUnknownEffect(Id)(stdout).pipe(Effect.orDie)
  })

/** One thread: a before/after pair a person attached, then a message naming an image in the workspace. */
const seed = (options: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const thread = (yield* notre({ ...options, args: ['threads', 'new', 'Media proof', '--json'] })).id
    const send = (input: SendInput) => notre({ ...options, args: ['ops', 'run', 'messages.send', JSON.stringify({ thread, ...input }), '--json'] })
    yield* send({
      parts: [{ _tag: 'Text', text: 'The header before and after the fix' }],
      attachments: [
        { base64: firstPicture, name: 'header-before.png' },
        { base64: secondPicture, name: 'header-after.png' },
      ],
    })
    const named = yield* send({ parts: [{ _tag: 'Text', text: 'The phone capture is in `shots/later-phone.png`.' }] })

    return { thread, named: named.id }
  })

const shoot = (options: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly directory: string }) => (page: Page, name: string) =>
  Effect.gen(function* () {
    if (globalThis.process?.env.NOTRECODE_SCREENSHOTS !== '1') return
    yield* options.fs.makeDirectory(options.directory, { recursive: true })
    const bytes = yield* Effect.promise(() => page.screenshot({ animations: 'disabled', style: '#foldkit-devtools { display: none }' }))
    yield* writeScreenshotReported({ file: options.path.join(options.directory, name), bytes })
  })

const openAllMedia = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open all media')
    const row = page.locator('#palette-list [role="option"]', { hasText: 'Open all media' }).first()
    yield* Effect.promise(() => row.waitFor({ timeout: 15_000 }))
    yield* Effect.promise(() => row.click())
    yield* seeAttached(page, '[data-media-panel]')
  })

const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

describe('web: the Media panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws a thread’s pictures by day, a pair side by side in the viewer, and jumps to the message',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          // The thread's workspace: the dev server serves it, so fs.readImage reads the image a message names inside it.
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-media-project-' })
          yield* fs.makeDirectory(path.join(project, 'shots'), { recursive: true })
          const { open, pageErrors, home, invoke } = yield* openSession('[]', { devArgs: ['--project', project] })
          yield* fs.writeFile(
            path.join(project, 'shots', 'later-phone.png'),
            Uint8Array.from(atob(picture), char => char.charCodeAt(0)),
          )
          yield* fs.makeDirectory(path.join(project, '.tmp'), { recursive: true })
          yield* fs.writeFile(
            path.join(project, '.tmp', 'preview.png'),
            Uint8Array.from(atob(picture), char => char.charCodeAt(0)),
          )
          yield* fs.writeFileString(path.join(project, '.tmp', 'report.html'), '<h1>Report</h1>')
          const seeded = yield* seed({ home, project })
          const shot = shoot({ fs, path, directory: path.resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'artifacts', 'artifacts') })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openAllMedia(page)
            yield* Effect.promise(() => page.locator('[data-media-tile]').first().waitFor({ timeout: 15_000 }))
            yield* Effect.promise(() => page.locator('[data-media-tile]').nth(1).waitFor())
            assert.strictEqual(yield* count(page, '[data-media-tile]'), 2, 'the pair is one tile, the named image another')
            assert.strictEqual(yield* count(page, '[data-media-pair]'), 1)
            assert.strictEqual(yield* count(page, '[data-media-panel][data-media-scope=""]'), 1, 'over every thread, not the focused one')
            // The named image is read from the thread's workspace through fs.readImage.
            yield* Effect.promise(() => page.locator('[data-media-tile] img[src^="data:image/png"]').first().waitFor({ timeout: 15_000 }))
            // Every tile's picture decoded before the evidence is taken, never a frame of grey placeholders.
            yield* Effect.promise(() =>
              page.waitForFunction(() => {
                const pictures = [...document.querySelectorAll<HTMLImageElement>('[data-media-tile] img')]
                return pictures.length === 3 && pictures.every(picture => picture.complete && picture.naturalWidth > 0)
              }),
            )
            yield* shot(page, `media-${viewport.name}-01-grid.png`)

            yield* Effect.promise(() => page.locator('[data-media-pair]').click())
            yield* Effect.promise(() => page.locator('[data-media-compare] img[data-media-full]').first().waitFor({ state: 'visible', timeout: 15_000 }))
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-media-title]').innerText()),
              'Before and after · header-before.png → header-after.png',
            )
            assert.match(yield* Effect.promise(() => page.locator('[data-media-facts]').innerText()), /^2 of 2 · (?:#1 · )?You · /u)
            yield* shot(page, `media-${viewport.name}-02-viewer.png`)

            yield* pressKey(page, '=')
            yield* Effect.promise(() => page.locator('[data-media-compare] [data-media-scale="1.5"] img').nth(1).waitFor())
            yield* shot(page, `media-${viewport.name}-02-zoom.png`)
            yield* pressKey(page, '0')
            yield* Effect.promise(() => page.locator('[data-media-compare] [data-media-scale="1"] img').nth(1).waitFor())

            yield* pressKey(page, 'ArrowLeft')
            yield* Effect.promise(() => page.locator('[data-media-viewer] [data-media-full]').first().waitFor({ timeout: 5_000 }))
            yield* Effect.promise(() => page.locator('[data-media-jump]').click())
            yield* Effect.promise(() => page.locator(`[data-message-id="${seeded.named}"]`).first().waitFor({ state: 'visible', timeout: 15_000 }))
            yield* shot(page, `media-${viewport.name}-03-jumped.png`)
            yield* Effect.promise(() => page.locator('#thread-menu').click())
            yield* Effect.promise(() => page.locator('[data-tab-menu-item]', { hasText: 'Media…' }).first().click())
            yield* Effect.promise(() => page.getByRole('button', { name: 'Folder', exact: true }).click())
            yield* Effect.promise(() => page.locator('button[data-tip=".tmp/preview.png"] img').waitFor({ state: 'visible' }))
            yield* seeAttached(page, 'button[data-tip=".tmp/report.html"]')
            yield* shot(page, `media-${viewport.name}-04-folder.png`)
            yield* Effect.promise(() => page.close())
          }
          // A single busy message crosses the first page. Its first two pictures have disappeared.
          const names = Array.from({ length: 96 }, (_, index) => `shots/image-${index}.png`)
          const bytes = Uint8Array.from(atob(picture), char => char.charCodeAt(0))
          for (const name of names.slice(2)) yield* fs.writeFile(path.join(project, name), bytes)
          yield* invoke('messages.send', { thread: seeded.thread, parts: [{ _tag: 'Text', text: names.map(name => '`' + name + '`').join(' ') }] })
          const page = yield* open({ name: 'scroll', width: 390, height: 844, touch: true })
          yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(seeded.thread)}`))
          yield* Effect.promise(() => page.locator('#thread-menu').click())
          yield* Effect.promise(() => page.locator('[data-tab-menu-item]', { hasText: 'Media…' }).first().click())
          yield* Effect.promise(() => page.locator('[data-media-tile][aria-label*="image-2.png"]').waitFor())
          const end = page.locator('[data-media-end]')
          yield* Effect.promise(() => end.waitFor({ state: 'attached' }))
          assert.strictEqual(yield* count(page, '[data-media-unreadable]'), 0)
          const toggle = page.locator('[data-media-filter]')
          yield* Effect.promise(() => toggle.click())
          yield* Effect.promise(() => page.locator('[data-media-gone]').click())
          const missing = page.locator('[data-media-unreadable]')
          yield* Effect.promise(() => missing.nth(1).waitFor())
          const clear = page.locator('[data-media-clear]')
          if (!(yield* Effect.promise(() => clear.isVisible()))) yield* Effect.promise(() => toggle.click())
          yield* Effect.promise(() => clear.click())
          yield* Effect.promise(() => missing.first().waitFor({ state: 'detached' }))
          yield* Effect.promise(() => page.locator('[data-media-undo]').click())
          yield* Effect.promise(() => missing.nth(1).waitFor())
          const initial = yield* count(page, '[data-media-tile]')
          assert.isBelow(initial, names.length)
          yield* Effect.promise(() => end.scrollIntoViewIfNeeded())
          yield* Effect.promise(() => page.locator('[data-media-tile]').nth(initial).waitFor({ state: 'attached' }))
          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium, three CLI calls on a cold home, and two viewports.
      180_000,
    )
  })
})
