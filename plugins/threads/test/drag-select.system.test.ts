import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { listOption, liveTimeout, openSession, openThreads, platform, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The band a mouse draws over the thread list's rows (`drag-select.ts`, open ask00076): a real pointer, moved in steps,
 * because the band is read from `pointermove` events and from the row under the pointer — a simulated click proves
 * nothing here. The list is drawn by state, in two sections, so the band's rows must come from the screen: a drag takes
 * exactly the rows drawn between its ends, never a row of a folded section nor one the list holds elsewhere.
 *
 * The press takes those rows into the list's own selection, Shift adds instead of replacing, Escape puts back what the
 * press found, the archive folds them into one stack, and one notice says the count once with the Undo of the batch. A
 * finger changes nothing: the phone cell drags a real touch over the rows and the selection stays empty.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

const Created = Schema.Struct({ id: Schema.String })

/** Six rows: two of them pinned, so the list draws a Pinned section above the Earlier one. */
const titles = ['Drag alpha', 'Drag bravo', 'Drag charlie', 'Drag delta', 'Drag echo', 'Drag foxtrot'] as const
const pinned = ['Drag bravo', 'Drag delta'] as const

const call = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')

    return { server, token }
  })

/** One row per title, through the app's own operations: no turn, so the list is ready in a moment. */
const seed = (page: Page, title: string) =>
  Effect.gen(function* () {
    const { server, token } = yield* call(page)
    const created = yield* invokeOperation({ server, token, operation: 'threads.create', input: { title } }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Created))),
    )
    yield* invokeOperation({ server, token, operation: 'messages.send', input: { thread: created.id, parts: [{ _tag: 'Text', text: title }] } })

    return created.id
  })

const rowOf = (page: Page, title: string) => page.locator('#threads [data-thread]').filter({ hasText: title }).first()

/** A real press on a row, held: the caller moves the pointer and lets go. */
const pressOn = (page: Page, title: string) =>
  Effect.promise(async () => {
    const box = await rowOf(page, title).boundingBox()
    if (box === null) throw new Error(`no row ${title}`)
    const x = box.x + box.width / 2
    await page.mouse.move(x, box.y + box.height / 2)
    await page.mouse.down()
    // Past the 6 px slop: a nudge stays a click on the row.
    await page.mouse.move(x, box.y + box.height / 2 + 10, { steps: 2 })

    return { x, top: box.y + box.height / 2 }
  })

/** Drags from where the press is to the middle of `title`, in steps, as a hand crosses the rows. */
const dragTo = (page: Page, held: { readonly x: number; readonly top: number }, title: string) =>
  Effect.promise(async () => {
    const box = await rowOf(page, title).boundingBox()
    if (box === null) throw new Error(`no row ${title}`)
    await page.mouse.move(held.x, box.y + box.height / 2, { steps: 8 })
  })

describe('the rows a mouse drag passes', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'are the rows drawn between its ends, add with Shift, restore with Escape, and fold into one notice',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          const page = yield* open(desktop)
          // An installation without a thread draws "No threads yet" instead of the list, once its first read answers.
          yield* Effect.promise(() => page.locator('[data-thread-list-empty]').waitFor({ state: 'attached', timeout: 45_000 }))
          for (const title of titles) yield* seed(page, title)
          // A pin is the one section the list draws without a turn to run: two state sections, then, on one screen.
          const { server, token } = yield* call(page)
          const ids = new Map<string, string>()
          for (const title of titles) ids.set(title, (yield* Effect.promise(() => rowOf(page, title).getAttribute('data-thread'))) ?? '')
          for (const title of pinned) yield* invokeOperation({ server, token, operation: 'threads.mark', input: { thread: ids.get(title), pinned: true } })
          // The rows were seeded and pinned behind the page's back: the list reads them in its page.
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('#section-pinned').waitFor({ state: 'attached', timeout: 45_000 }))
          yield* Effect.promise(() => page.locator('#section-earlier').waitFor({ state: 'attached', timeout: 45_000 }))
          yield* seeText(page, '#threads [data-thread]', 'Drag foxtrot')
          yield* listOption(page, 'select')
          // The fold is motion: with it on, as a person who did not ask for less motion sees it.
          yield* Effect.promise(() => page.emulateMedia({ reducedMotion: 'no-preference' }))

          /** The rows the list draws as a person can pick them, in the order the screen holds them. */
          const drawn = () =>
            Effect.promise(() => page.locator('#threads li[data-thread] [data-pick]').evaluateAll(rows => rows.map(row => row.getAttribute('data-pick') ?? '')))

          // Two sections drawn, one of them folded away: its two rows are on no screen at all.
          assert.strictEqual(yield* drawn().pipe(Effect.map(rows => rows.length)), titles.length, 'every row is drawn')
          yield* Effect.promise(() => page.locator('#section-pinned').click())
          const left = yield* drawn()
          assert.strictEqual(left.length, titles.length - pinned.length, 'the folded section draws no row')

          // A drag from the first drawn row of Earlier to the last takes the four rows between them, and only those:
          // the two pinned rows are in the list, in no band.
          const held = yield* pressOn(page, 'Drag foxtrot')
          yield* dragTo(page, held, 'Drag alpha')
          yield* seeText(page, '#selection-count', '4 selected')
          // The band is drawn while the button is held, and it selects no text: the row's own label is what the
          // pointer crosses.
          const selectedText = yield* Effect.promise(() => page.evaluate(() => document.getSelection()?.toString() ?? ''))
          assert.strictEqual(selectedText, '', 'a band selects rows, never the words in them')
          yield* paths.shoot(page, 'drag-select-band.png')
          yield* Effect.promise(() => page.mouse.up())

          // Shift or Cmd pressed while the pointer rests on a row follows it at once: the picked row outside the band
          // joins the two it draws, with no move of the pointer in between. Leaving the mode and entering it again
          // forgets the band's rows, so one picked row is the base the drag adds to.
          yield* Effect.promise(() => page.locator('#thread-select').click())
          yield* listOption(page, 'select')
          yield* Effect.promise(() => page.getByRole('checkbox', { name: 'Select Drag alpha', exact: true }).click())
          yield* seeText(page, '#selection-count', '1 selected')
          const same = yield* pressOn(page, 'Drag foxtrot')
          yield* dragTo(page, same, 'Drag echo')
          yield* seeText(page, '#selection-count', '2 selected')
          yield* Effect.promise(() => page.keyboard.down('Shift'))
          yield* seeText(page, '#selection-count', '3 selected')
          // Letting the key go mid-drag follows too: the band replaces again, as the same drag without Shift does.
          yield* Effect.promise(() => page.keyboard.up('Shift'))
          yield* seeText(page, '#selection-count', '2 selected')
          yield* Effect.promise(() => page.mouse.up())

          // Escape puts the selection back to what the press found, and the release it was held through opens nothing:
          // the row it began on never becomes a click.
          const before = page.url()
          const escaped = yield* pressOn(page, 'Drag foxtrot')
          yield* dragTo(page, escaped, 'Drag alpha')
          yield* seeText(page, '#selection-count', '4 selected')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          // Held across the frames the swallow's own task ends in, then let go: the release still clicks nothing.
          yield* Effect.promise(() =>
            page.evaluate(() => new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => done(null))))),
          )
          yield* Effect.promise(() => page.mouse.up())
          yield* seeText(page, '#selection-count', '2 selected')
          assert.strictEqual(page.url(), before, 'the row the press began on never opened')

          // The release is not a click on the row it began on, and it does not eat the next one: a drag, then Archive
          // selected at once, says the count once and the rows leave. (The 200 ms stack they fold into is the scene
          // test's to prove: in the app the watch's own `Archived` event can take a row in the same breath.)
          const last = yield* pressOn(page, 'Drag foxtrot')
          yield* dragTo(page, last, 'Drag charlie')
          yield* Effect.promise(() => page.mouse.up())
          yield* Effect.promise(() => page.locator('#archive-selected').click())
          yield* seeText(page, '#toast', '3 threads archived')
          // The row that went, by its own id: the one the band left ('Drag alpha') stays where it was.
          yield* Effect.promise(() => page.locator(`#threads [data-thread="${ids.get('Drag charlie') ?? ''}"]`).waitFor({ state: 'detached', timeout: 10_000 }))
          yield* paths.shoot(page, 'drag-select-archived.png')

          // The one Undo brings them back, through the page action a client without a list also runs.
          yield* Effect.promise(() => page.locator('#toast-undo').click())
          yield* seeText(page, '#threads [data-thread]', 'Drag foxtrot')

          // A finger adds no gesture: a real touch, dragged down the same rows, selects nothing.
          const touch = yield* open(phone)
          yield* Effect.promise(() => touch.locator('[data-wb-root][data-phone]').waitFor({ state: 'attached', timeout: 45_000 }))
          yield* openThreads(touch, phone)
          yield* seeText(touch, '#threads [data-thread]', 'Drag alpha')
          yield* listOption(touch, 'select')
          const box = yield* Effect.promise(async () => {
            const row = await rowOf(touch, 'Drag alpha').boundingBox()
            if (row === null) throw new Error('the row is drawn')
            return row
          })
          yield* Effect.promise(async () => {
            const client = await touch.context().newCDPSession(touch)
            const x = box.x + box.width / 2
            await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: box.y + box.height / 2 }] })
            for (const step of [0.25, 0.5, 0.75, 1]) {
              await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: box.y + box.height / 2 + box.height * step }] })
            }
            await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
            await client.detach()
          })
          yield* seeText(touch, '#selection-count', 'Select threads to archive')

          yield* Effect.promise(() => touch.close())
          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
