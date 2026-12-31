import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { composerValue, fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A draft whose files are too large for the browser's text storage, in a real browser (^dfpr7ff2): the bytes wait in
 * IndexedDB, which only a browser has, and come back after a thread switch, a reload and a closed tab. Sending empties
 * the device record, and a browser that refuses to save says so and still sends.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const script = JSON.stringify([{ text: ['Hi.'] }, { text: ['Both files read.'] }, { text: ['Read it all the same.'] }])

/** Pastes files of `size` bytes each, filled with a byte that names the file, so a mixed-up restore would show. */
const pasteFiles = (page: Page, names: ReadonlyArray<string>, size: number) =>
  Effect.promise(() =>
    page.evaluate(
      ({ names, size }) => {
        const transfer = new DataTransfer()
        for (const [index, name] of names.entries())
          transfer.items.add(new File([new Uint8Array(size).fill(index + 1)], name, { type: 'application/octet-stream' }))
        const draft = document.querySelector<HTMLElement>('#message-draft')
        draft?.focus()
        draft?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
      },
      { names: [...names], size },
    ),
  )

/** Waits until the tray holds exactly `expected` files, all read (a tile shows while its file is still read, marked busy); `step` and what the page held instead name a failure. */
const seeTiles = (page: Page, expected: number, step: string) =>
  Effect.promise(async () => {
    const tiles = page.locator('#attachment-tray [data-part="pending-file"]')
    try {
      await page.waitForFunction(
        expected =>
          document.querySelectorAll('#attachment-tray [data-part="pending-file"]').length === expected &&
          document.querySelector('#attachment-tray [data-part="pending-file"][aria-busy="true"]') === null,
        expected,
        { timeout: 15_000 },
      )
    } catch (cause) {
      const kept = await page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith('notrecode.draft.'))
          .map(([key, value]) => `${key}: ${value.slice(0, 300)}`),
      )
      throw new Error(
        `${step}: ${await tiles.count()} files instead of ${expected} at ${page.url()}; kept: ${kept.join(' | ')}; page: ${(await page.locator('body').innerText()).slice(0, 600)}`,
        { cause },
      )
    }
  })

/**
 * Waits until the device holds `expected` draft records, each one named by a kept draft. The loop runs in the page:
 * `waitForFunction` takes the promise of an async condition for a yes. Never opens a database the page has not made: that
 * would make it empty.
 */
const seeRecords = (page: Page, expected: number, step: string) =>
  Effect.promise(async () => {
    const found = await page.evaluate(async expected => {
      const keysNow = async () => {
        const known = await indexedDB.databases()
        if (!known.some(each => each.name === 'notrecode-draft-files')) return []
        return await new Promise<ReadonlyArray<string>>((resolve, reject) => {
          const open = indexedDB.open('notrecode-draft-files')
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const request = open.result.transaction('files').objectStore('files').getAllKeys()
            request.onsuccess = () => {
              open.result.close()
              resolve(request.result.map(String))
            }
            request.onerror = () => reject(request.error)
          }
        })
      }
      const named = (key: string) =>
        Object.entries(localStorage).some(([entry, value]) => entry.startsWith('notrecode.draft.') && value.includes(JSON.stringify(key)))
      const until = performance.now() + 15_000
      let keys = await keysNow()
      while ((keys.length !== expected || !keys.every(named)) && performance.now() < until) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        keys = await keysNow()
      }
      return { keys, right: keys.length === expected && keys.every(named) }
    }, expected)
    if (!found.right) throw new Error(`${step}: ${found.keys.length} device records instead of ${expected}, or one no draft names: ${found.keys.join(' | ')}`)
  })

const seeDraft = (page: Page, words: string) =>
  Effect.promise(() =>
    page.waitForFunction(words => document.querySelector<HTMLTextAreaElement>('#message-draft')?.value.trimEnd() === words, words, { timeout: 15_000 }),
  )

// Pause delivery of one real IndexedDB open result until navigation. No file read or write can
// complete in the departing document, and the next document uses the same database normally.
const holdDevice = (page: Page) =>
  Effect.promise(() =>
    page.addInitScript(() => {
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (name, version) {
        const request = open.call(this, name, version)
        if (name === 'notrecode-draft-files' && sessionStorage.getItem('hold-draft') === 'yes') {
          sessionStorage.removeItem('hold-draft')
          request.addEventListener(
            'success',
            event => {
              event.stopImmediatePropagation()
              request.result.close()
              document.documentElement.dataset.draftHeld = 'yes'
            },
            { once: true, capture: true },
          )
        }
        return request
      }
    }),
  )

const holdNext = (page: Page) => Effect.promise(() => page.evaluate(() => sessionStorage.setItem('hold-draft', 'yes')))
const held = (page: Page) => seeAttached(page, 'html[data-draft-held="yes"]')

describe('web: large draft files wait in device storage', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `${viewport.name}: restore across reloads, discard, warn once after an interrupted save and still send after refusal`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors } = yield* openSession(script)
            const opened = yield* open(viewport)
            const browser = opened.context().browser()
            if (browser === null) return yield* Effect.die('the session has no browser')
            // A page `open` gives owns its context, which ends with it. Closed tabs need one that outlives its pages.
            const context = yield* Effect.acquireRelease(
              Effect.promise(() => browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: 'reduce' })),
              context => Effect.promise(() => context.close()),
            )
            const tabErrors: Array<string> = []
            context.on('weberror', error => tabErrors.push(error.error().message))
            const tab = (address: string) =>
              Effect.gen(function* () {
                const page = yield* Effect.promise(() => context.newPage())
                yield* Effect.promise(() => page.goto(address, { timeout: 60_000 }))
                yield* seeAttached(page, '#connection[data-status="connected"]')

                return page
              })
            const first = yield* tab(opened.url())
            yield* fill(first, '#message-draft', 'First')
            yield* press(first, '#message-draft', 'Enter')
            yield* seeText(first, '#messages', 'Hi.')
            const address = first.url()
            const thread = new URL(address).searchParams.get('thread') ?? ''
            assert.isNotEmpty(thread)
            const draftKey = `notrecode.draft.${thread}`

            // 12 MiB together: more than the text storage of any browser takes.
            yield* fill(first, '#message-draft', 'read both')
            yield* pasteFiles(first, ['one.bin', 'two.bin'], 6 * 1024 * 1024)
            yield* seeTiles(first, 2, 'pasted')
            yield* seeRecords(first, 1, 'pasted')

            // Another thread and back. The phone keeps its list on another screen; the reload below covers its read.
            if (viewport.name === 'desktop') {
              yield* Effect.promise(() => first.locator('#sidebar-new-thread').click())
              yield* seeTiles(first, 0, 'new thread page')
              yield* Effect.promise(() => first.locator(`#threads [data-thread="${thread}"] button`).first().click())
              yield* seeDraft(first, 'read both')
              yield* seeTiles(first, 2, 'back in the thread')
              yield* seeRecords(first, 1, 'back in the thread')
            }

            // The first restoration has started but cannot reach storage yet. Reload without losing the reference.
            yield* holdDevice(first)
            yield* holdNext(first)
            yield* Effect.promise(() => first.reload({ waitUntil: 'domcontentloaded' }))
            yield* held(first)
            yield* seeDraft(first, 'read both')
            yield* seeTiles(first, 0, 'while restoring')
            yield* Effect.promise(() => first.reload())
            yield* seeDraft(first, 'read both')
            yield* seeTiles(first, 2, 'after a reload')

            // A second tab edits the words while the first is open; then both are closed.
            const second = yield* tab(address)
            yield* seeTiles(second, 2, 'in a second tab')
            yield* fill(second, '#message-draft', 'read both, please')
            yield* Effect.promise(() =>
              second.waitForFunction(
                () => Object.entries(localStorage).some(([key, value]) => key.startsWith('notrecode.draft.') && value.includes('read both, please')),
                null,
                {
                  timeout: 10_000,
                },
              ),
            )
            yield* seeRecords(second, 1, 'in a second tab')
            yield* Effect.promise(() => first.close())
            yield* Effect.promise(() => second.close())

            const page = yield* tab(address)
            yield* seeDraft(page, 'read both, please')
            yield* seeTiles(page, 2, 'after closed tabs')

            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Both files read.')
            yield* seeText(page, '#messages [data-part="file-chip"]', 'one.bin')
            yield* seeTiles(page, 0, 'once sent')
            yield* seeRecords(page, 0, 'once sent')

            // Discard both the words and the file. Neither should reappear on a fresh page.
            yield* fill(page, '#message-draft', 'discard this draft')
            yield* pasteFiles(page, ['discard.bin'], 512 * 1024)
            yield* seeTiles(page, 1, 'before discarding')
            yield* seeRecords(page, 1, 'before discarding')
            yield* Effect.promise(() => page.getByRole('button', { name: 'Remove discard.bin' }).click())
            yield* fill(page, '#message-draft', '')
            yield* seeRecords(page, 0, 'discarded')
            yield* Effect.promise(() => page.waitForFunction(key => localStorage.getItem(key) === null, draftKey))
            yield* holdDevice(page)
            yield* Effect.promise(() => page.reload())
            yield* seeDraft(page, '')
            yield* seeTiles(page, 0, 'after discarding')

            // A reload between saving the reference and writing its bytes leaves a missing record.
            yield* holdNext(page)
            yield* fill(page, '#message-draft', 'keep the words')
            yield* pasteFiles(page, ['interrupted.bin'], 512 * 1024)
            yield* held(page)
            yield* seeTiles(page, 1, 'while saving')
            yield* Effect.promise(() => page.reload())
            yield* seeDraft(page, 'keep the words')
            const missing = 'Could not restore the draft files on this device. Reattach them before sending.'
            yield* seeText(page, 'body', missing)
            yield* seeTiles(page, 0, 'record missing')
            const kept = yield* Effect.promise(() => page.evaluate(key => localStorage.getItem(key), draftKey))
            assert.include(kept ?? '', 'keep the words')
            assert.notInclude(kept ?? '', '"files":')
            yield* Effect.promise(() => page.reload())
            yield* seeDraft(page, 'keep the words')
            assert.isFalse(yield* Effect.promise(() => page.getByText(missing).isVisible()))

            // The device refuses to save: the page says so, keeps the file and still sends it.
            yield* Effect.promise(() =>
              page.evaluate(() => {
                IDBFactory.prototype.open = () => {
                  throw new DOMException('refused by the test', 'QuotaExceededError')
                }
              }),
            )
            yield* pasteFiles(page, ['three.bin'], 6 * 1024 * 1024)
            yield* seeTiles(page, 1, 'a refused save')
            yield* seeText(page, 'body', 'Device storage is full or unavailable.')
            yield* fill(page, '#message-draft', 'send it anyway')
            assert.strictEqual((yield* Effect.promise(() => composerValue(page.locator('#message-draft')))).trimEnd(), 'send it anyway')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Read it all the same.')
            yield* seeTiles(page, 0, 'sent after a refused save')
            assert.deepStrictEqual([...pageErrors, ...tabErrors], [])
          }).pipe(Effect.scoped),
        // Boots the dev server and Chromium, then uploads 18 MiB and reloads during device reads and writes.
        90_000,
      )
  })
})
