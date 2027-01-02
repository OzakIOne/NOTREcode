import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path, Schedule, Schema } from 'effect'
import { desktop, liveTimeout, openSession, phone, platform, seeAttached, seeGone, seeText, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * Excalidraw's own controls inside the page: the page's preset styles every bare checkbox and radio, and Excalidraw lays
 * invisible native ones over the switches it draws, so its export dialog showed both. In a real browser because the claim
 * is what the two stylesheets add up to. Two browsers then draw on one board together: a shape drawn in one is in the other
 * at once, without a reload, which the other proves by removing it. Screenshots under `plugins/whiteboard/artifacts/` with
 * `NOTRECODE_SCREENSHOTS=1`; the pictures of two people drawing together are in `board-cursors.system.test.ts`, the one
 * session where the board has two named people whose cursors it shows.
 */

const Created = Schema.Struct({ id: Schema.String })
const Read = Schema.Struct({
  scene: Schema.Struct({ elements: Schema.Array(Schema.Struct({ type: Schema.String, isDeleted: Schema.optionalKey(Schema.Boolean) })) }),
})
type Read = typeof Read.Type
const rectangles = (read: Read) => read.scene.elements.filter(element => element.type === 'rectangle')

const dialog = '.excalidraw-modal-container'

/** What each native input of the export dialog draws by itself: nothing, when the editor's sheet has the last word. */
const drawnByInputs = (page: Page) =>
  Effect.promise(() =>
    page.locator(`${dialog} :is(input[type="checkbox"], input[type="radio"])`).evaluateAll(inputs =>
      inputs.map(input => {
        const own = getComputedStyle(input)
        return { border: own.borderTopWidth, background: own.backgroundColor, tick: getComputedStyle(input, '::before').content }
      }),
    ),
  )

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('web: a whiteboard in the Excalidraw editor', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the export dialog with the editor’s controls alone, names the file after the board, and shares a drawn shape with a second browser',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const { paths, invoke, openAt, pageErrors } = yield* openSession('[]', { artifacts: path.resolve(import.meta.dirname, '..', 'artifacts') })
          yield* invoke('plugins.enable', { id: 'whiteboard' })
          yield* invoke('plugins.enable', { id: 'shared-panels' })
          const board = yield* invoke('whiteboard.create', {
            title: 'Login flow',
            shapes: [
              { kind: 'rectangle', id: 'client', text: 'Client' },
              { kind: 'rectangle', id: 'server', text: 'Server' },
              { kind: 'arrow', from: 'client', to: 'server' },
            ],
          }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Created)))

          const stored = (until: (read: Read) => boolean) =>
            invoke('whiteboard.read', { boardId: board.id }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Read)),
              Effect.repeat({ until, schedule: Schedule.spaced('100 millis') }),
              Effect.timeout('15 seconds'),
            )
          const drawBox = (page: Page, at: number) =>
            Effect.gen(function* () {
              yield* click(page, '[data-board-canvas] [data-testid="toolbar-rectangle"]')
              const box = yield* Effect.promise(() => page.locator('[data-board-canvas]').boundingBox())
              assert.isNotNull(box)
              const [x, y] = [box.x + box.width * at, box.y + box.height * 0.8]
              yield* Effect.promise(async () => {
                await page.mouse.move(x, y)
                await page.mouse.down()
                await page.mouse.move(x + 90, y + 40, { steps: 4 })
                await page.mouse.up()
              })
            })

          // The board itself at both sizes, both taken before anything is drawn on it: one scene, so neither picture
          // keeps a shape the other take made.
          for (const viewport of [desktop, phone]) {
            const page = yield* openAt(viewport, '/?view=whiteboard')
            yield* click(page, '[data-board-action="open"]')
            yield* seeVisible(page, '[data-board-canvas] canvas.interactive', 60_000)
            yield* seeText(page, '[data-board-status]', 'Saved')
            yield* paths.shoot(page, `wb-board-${viewport.name}.png`)
          }

          for (const viewport of [desktop, phone]) {
            const page = yield* openAt(viewport, '/?view=whiteboard')
            // Without the browser's save dialog, which no test can answer, the editor downloads the file. It looks once, as it loads.
            yield* Effect.promise(() =>
              page.evaluate(() => {
                Reflect.deleteProperty(globalThis, 'showSaveFilePicker')
                Reflect.deleteProperty(globalThis, 'showOpenFilePicker')
              }),
            )
            yield* click(page, '[data-board-action="open"]')
            yield* seeVisible(page, '[data-board-canvas] canvas.interactive', 60_000)
            yield* seeText(page, '[data-board-status]', 'Saved')
            // The editor's bottom bar keeps its corner: the shell's New button is not over it.
            if (viewport === phone) assert.isFalse(yield* Effect.promise(() => page.locator('#phone-nav-new').isVisible()))

            yield* click(page, '[data-testid="main-menu-trigger"]')
            yield* click(page, '[data-testid="image-export-button"]')
            yield* seeAttached(page, `${dialog} #exportEmbedSwitch`)
            const drawn = yield* drawnByInputs(page)
            assert.isAtLeast(drawn.length, 5)
            for (const input of drawn) assert.deepStrictEqual(input, { border: '0px', background: 'rgba(0, 0, 0, 0)', tick: 'none' })
            yield* paths.shoot(page, `wb-export-${viewport.name}.png`)

            if (viewport === desktop) {
              const [download] = yield* Effect.promise(() =>
                Promise.all([page.waitForEvent('download'), page.locator(dialog).getByRole('button', { name: 'Export to PNG' }).click()]),
              )
              assert.match(download.suggestedFilename(), /^Login flow.*\.png$/u)
              // On the dialog itself: an export over 50 ms disables its button, which drops the focus out of the dialog.
              yield* Effect.promise(() => page.locator(`${dialog} .Modal__content`).press('Escape'))
              yield* seeGone(page, dialog)

              yield* drawBox(page, 0.5)
              // The board's own "Saving…" can be over before it is painted: the stored scene is the claim.
              yield* stored(saved => rectangles(saved).length === 3)
            }
          }

          // Two browsers on the board at once: the shape one draws reaches the other while it is open.
          const [one, two] = [yield* openAt(desktop, '/?view=whiteboard'), yield* openAt(desktop, '/?view=whiteboard')]
          for (const page of [one, two]) {
            yield* click(page, '[data-board-action="open"]')
            yield* seeVisible(page, '[data-board-canvas] canvas.interactive', 60_000)
            yield* seeText(page, '[data-board-status]', 'Saved')
          }
          yield* drawBox(one, 0.3)
          yield* stored(saved => rectangles(saved).length === 4)

          // The same board on two phones: what one draws shows on the other before it is finished.
          const [smallOne, smallTwo] = [yield* openAt(phone, '/?view=whiteboard'), yield* openAt(phone, '/?view=whiteboard')]
          for (const page of [smallOne, smallTwo]) {
            yield* click(page, '[data-board-action="open"]')
            yield* seeVisible(page, '[data-board-canvas] canvas.interactive', 60_000)
            yield* seeText(page, '[data-board-status]', 'Saved')
          }
          yield* drawBox(smallOne, 0.55)
          yield* stored(saved => rectangles(saved).length === 5)

          // The second removes everything it shows: the new shape goes too only when it was drawn there.
          yield* Effect.promise(async () => {
            await two.locator('[data-board-canvas] [data-testid="toolbar-selection"]').first().click()
            await two.locator('[data-board-canvas] canvas.interactive').click({ position: { x: 8, y: 8 } })
            await two.keyboard.press('ControlOrMeta+a')
            await two.keyboard.press('Delete')
          })
          const after = yield* stored(saved => rectangles(saved).every(shape => shape.isDeleted === true))
          assert.lengthOf(rectangles(after), 5)
          assert.deepStrictEqual([...pageErrors], [])
        }),
      liveTimeout,
    )
  })
})
