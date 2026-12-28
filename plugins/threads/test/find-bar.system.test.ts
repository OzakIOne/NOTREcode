import { assert, describe, it } from '@effect/vitest'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Console, Deferred, Effect, Schema } from 'effect'
import { onCalls, openSession, platform, pressKey, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Find in thread, loaded with the first search: the shortcut opens it with the field focused, the count starts at the
 * newest match, Enter reaches older ones and marks them, and Escape closes it and drops its marks.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]
/** More than the newest page (80), so the oldest match, row 11, is one the page has not read. */
const messages = 120
/** Rows 11 and 110 to 119. */
const matches = 11

const human = { id: 'local', kind: 'human', installation: null } as const
const now = Date.UTC(2026, 11, 24, 6)
const exported = {
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'finding',
    title: 'A thread to search',
    project: null,
    createdBy: human,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `f${index + 1}`,
    thread: 'finding',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}.\n\nmore` }],
    author: human,
    onBehalfOf: null,
    correlationId: `f${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
}

const WithId = Schema.Struct({ id: Schema.String })

/** The longest thread: enough pages that the old message is far outside the newest window. */
const longMessages = 400
/** The one message that holds the word only an old page has, made taller than the page. */
const oldSeq = 12
const oldWord = 'antlerword'
const tallText = `${Array.from({ length: 160 }, (_, index) => `Filler line ${String(index + 1)}.`).join('\n\n')}\n\nThe ${oldWord} sits at the end.`
const longExported = {
  ...exported,
  thread: {
    ...exported.thread,
    id: 'finding-long',
    createdAt: now - longMessages * 60_000,
  },
  messages: Array.from({ length: longMessages }, (_, index) => ({
    id: `l${index + 1}`,
    thread: 'finding-long',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: index + 1 === oldSeq ? tallText : `Row ${index + 1}.\n\nmore` }],
    author: human,
    onBehalfOf: null,
    correlationId: `l${index + 1}`,
    at: now - (longMessages - index) * 60_000,
  })),
}

interface Link {
  holdFind: boolean
  holdAround: boolean
  readonly held: Array<() => void>
  readonly calls: Array<{ readonly operation: string; readonly input: string }>
  onFind?: () => void
  onAround?: () => void
}

/** Records the page's calls and can hold the find request and the page around the match. */
const proxied = (page: Page, link: Link) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      (ws: WebSocketRoute) => {
        const server = ws.connectToServer()
        onCalls(ws, message => {
          const text = message.toString()
          const operation = /"operation":"([^"]+)"/u.exec(text)?.[1] ?? ''
          link.calls.push({ operation, input: text })
          if (link.holdFind && operation === 'messages.find') {
            link.held.push(() => server.send(message))
            link.onFind?.()
            return
          }
          if (link.holdAround && operation === 'messages.list' && text.includes('"around"')) {
            link.held.push(() => server.send(message))
            link.onAround?.()
            return
          }
          server.send(message)
        })
      },
    ),
  )

/** The thread scroller's scroll height now. */
const scrollHeight = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector('[id^="thread-scroll"]')
      return scroller === null ? 0 : scroller.scrollHeight
    }),
  )

/** A message row’s place in the scroller, found by a word only it holds, and the scrollbar’s own place. */
const rowPlace = (page: Page, word: string) =>
  Effect.promise(() =>
    page.evaluate(needle => {
      const scroller = document.querySelector('[id^="thread-scroll"]')
      const row = [...document.querySelectorAll('[data-message-id]')].find(each => each.textContent?.includes(needle) === true)
      if (scroller === null || row === undefined) return null
      const box = scroller.getBoundingClientRect()
      const rect = row.getBoundingClientRect()
      return {
        top: rect.top - box.top,
        bottom: rect.bottom - box.top,
        paneHeight: box.height,
        scrollTop: scroller.scrollTop,
        scrollHeight: scroller.scrollHeight,
      }
    }, word),
  )

/** Whether the current highlighted word is inside the pane, clear of the bar and the composer. */
const wordInSight = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      () => {
        const [found] = CSS.highlights.get('notre-find-current') ?? []
        if (!(found instanceof Range)) return false
        const scroller = document.querySelector('[id^="thread-scroll"]')
        if (scroller === null) return false
        const box = scroller.getBoundingClientRect()
        const text = found.getBoundingClientRect()
        const dock = document.querySelector('[data-part="thread-find-dock"]')?.getBoundingClientRect()
        const composer = document.querySelector('[data-part="composer-dock"]')?.getBoundingClientRect()
        const top = Math.max(box.top, dock !== undefined && dock.bottom > box.top && dock.top < box.bottom ? dock.bottom : box.top)
        const bottom = Math.min(box.bottom, composer !== undefined && composer.top < box.bottom && composer.bottom > box.top ? composer.top : box.bottom)
        return text.top >= top - 1 && text.bottom <= bottom + 1
      },
      undefined,
      { timeout: 30_000 },
    ),
  )

const sight = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const [range] = CSS.highlights.get('notre-find-current') ?? []
      const scroller = document.querySelector('[id^="thread-scroll"]')
      const row = range?.startContainer.parentElement?.closest('[data-message-id]')
      const text = range instanceof Range ? range.getBoundingClientRect() : undefined
      const box = scroller?.getBoundingClientRect()
      const dock = document.querySelector('[data-part="thread-find-dock"]')?.getBoundingClientRect()
      const composer = document.querySelector('[data-part="composer-dock"]')?.getBoundingClientRect()
      return {
        word: range?.toString() ?? '',
        rowHeight: row?.getBoundingClientRect().height ?? 0,
        paneHeight: box?.height ?? 0,
        top: text?.top ?? 0,
        bottom: text?.bottom ?? 0,
        scrollTop: scroller?.scrollTop ?? 0,
        scrollHeight: scroller?.scrollHeight ?? 0,
        bounds: {
          box: box === undefined ? null : { top: box.top, bottom: box.bottom },
          dock: dock === undefined ? null : { top: dock.top, bottom: dock.bottom },
          composer: composer === undefined ? null : { top: composer.top, bottom: composer.bottom },
        },
      }
    }),
  )

/** The words the page marks as the current match. */
const marked = (page: Page) =>
  Effect.promise(() => page.evaluate(() => [...(CSS.highlights.get('notre-find-current') ?? [])].map(range => range.toString()).join('|')))

const markShown = (page: Page, row: string) =>
  Effect.promise(() =>
    page.waitForFunction(row => {
      const [range] = CSS.highlights.get('notre-find-current') ?? []
      return range?.startContainer?.parentElement?.closest('[data-message-id]')?.textContent?.includes(row) === true
    }, row),
  )

describe('find in thread', { timeout: 120_000 }, () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens with the shortcut, marks a match nobody has scrolled to, and clears its marks when closed',
      () =>
        Effect.gen(function* () {
          const session = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname, env: { USER: 'alice' } })
          const { id } = Schema.decodeUnknownSync(WithId)(yield* session.invoke('threads.import', { document: exported, asNew: true }))
          for (const viewport of viewports) {
            const page = yield* session.openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 60_000)
            const bar = page.locator('[data-part="thread-find"]')
            assert.strictEqual(yield* Effect.promise(() => bar.count()), 0, 'no bar before the first search')
            yield* pressKey(page, 'ControlOrMeta+f')
            yield* Effect.promise(() => page.locator('[data-find-input]:focus').waitFor({ state: 'visible' }))
            yield* Effect.promise(() => page.keyboard.type('Row 11'))
            yield* seeText(page, '[data-find-count]', `1 of ${matches}`)
            yield* markShown(page, 'Row 119.')
            assert.strictEqual(yield* marked(page), 'Row 11')
            yield* session.paths.shoot(page, `find-bar-${viewport.name}.png`)
            yield* pressKey(page, 'Enter')
            yield* seeText(page, '[data-find-count]', `2 of ${matches}`)
            yield* markShown(page, 'Row 118.')
            yield* pressKey(page, 'Shift+Enter')
            yield* seeText(page, '[data-find-count]', `1 of ${matches}`)
            for (let step = 1; step < matches; step += 1) {
              yield* pressKey(page, 'Enter')
              yield* seeText(page, '[data-find-count]', `${step + 1} of ${matches}`)
            }
            yield* markShown(page, 'Row 11.')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => bar.waitFor({ state: 'detached' }))
            yield* Effect.promise(() => page.waitForFunction(() => !CSS.highlights.has('notre-find-current')))
          }
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, and imports the thread.
      120_000,
    )

    it.effect(
      'finds a word only an old tall message holds without loading the thread, keeps the word in view, and returns to the place',
      () =>
        Effect.gen(function* () {
          const session = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname, env: { USER: 'alice' } })
          const { id } = Schema.decodeUnknownSync(WithId)(yield* session.invoke('threads.import', { document: longExported, asNew: true }))
          for (const viewport of viewports) {
            const page = yield* session.openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            const link: Link = { holdFind: false, holdAround: false, held: [], calls: [] }
            const foundHeld = yield* Deferred.make<void>()
            const aroundHeld = yield* Deferred.make<void>()
            link.onFind = () => Deferred.doneUnsafe(foundHeld, Effect.void)
            link.onAround = () => Deferred.doneUnsafe(aroundHeld, Effect.void)
            yield* proxied(page, link)
            yield* Effect.promise(() => page.reload())
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${longMessages}.")`, 60_000)
            link.calls.length = 0
            yield* pressKey(page, 'ControlOrMeta+f')
            yield* Effect.promise(() => page.locator('[data-find-input]:focus').waitFor({ state: 'visible' }))
            const heightBefore = yield* scrollHeight(page)
            link.holdFind = true
            link.holdAround = true
            const typed: Array<number> = []
            let lastKeyAt = 0
            const letters = [...oldWord]
            for (const [index, letter] of letters.entries()) {
              if (index === letters.length - 1) lastKeyAt = performance.now()
              yield* Effect.promise(() => page.keyboard.type(letter))
              typed.push(yield* scrollHeight(page))
            }
            yield* Deferred.await(foundHeld).pipe(Effect.timeout('30 seconds'))
            const heightCounting = yield* scrollHeight(page)
            yield* Console.log(
              `find long ${viewport.name} heights before typing ${String(heightBefore)}, typed [${typed.join(', ')}], counting ${String(heightCounting)}`,
            )
            assert.isTrue(
              typed.every(height => height === heightBefore),
              'the scrollbar does not grow while typing',
            )
            assert.strictEqual(heightCounting, heightBefore, 'the scrollbar does not grow while the server counts')

            link.holdFind = false
            yield* Effect.sync(() => {
              for (const send of link.held.splice(0)) send()
            })
            yield* Deferred.await(aroundHeld).pipe(Effect.timeout('30 seconds'))
            yield* seeText(page, '[data-find-count]', '1 of 1')
            const heightAfterCounting = yield* scrollHeight(page)
            assert.strictEqual(heightAfterCounting, heightBefore, 'counting alone loads and grows nothing')
            const pageCalls = link.calls.filter(call => call.operation === 'messages.list')
            assert.isAtMost(pageCalls.length, 1, 'at most the one page around the match is read')
            assert.isTrue(
              pageCalls.every(call => call.input.includes('"around"')),
              'the one page read is the page around the match, never an older page of the thread',
            )

            link.holdAround = false
            yield* Effect.sync(() => {
              for (const send of link.held.splice(0)) send()
            })
            yield* seeText(page, '[data-find-count]', '1 of 1')
            yield* markShown(page, oldWord)
            const firstShownAt = performance.now()
            const early = yield* sight(page)
            yield* Console.log(`find long ${viewport.name} sight: ${JSON.stringify(early)}`)
            yield* wordInSight(page)
            const shown = yield* sight(page)
            const heightAfterShown = yield* scrollHeight(page)
            yield* Console.log(
              `find long ${viewport.name}: first match after ${String(Math.round(firstShownAt - lastKeyAt))} ms; heights before ${String(heightBefore)}, typing [${typed.join(', ')}], counting ${String(heightCounting)}, after counting ${String(heightAfterCounting)}, after shown ${String(heightAfterShown)}; calls ${JSON.stringify(pageCalls.map(call => call.operation))}`,
            )
            assert.strictEqual(shown.word, oldWord, 'the marked word is the one searched')
            assert.isAbove(shown.rowHeight, shown.paneHeight, 'the match sits in a message taller than the page')
            assert.isAtLeast(shown.top, 0)
            yield* session.paths.shoot(page, `find-long-${viewport.name}.png`)

            const bar = page.locator('[data-part="thread-find"]')
            const beforeClose = yield* rowPlace(page, oldWord)
            assert.ok(beforeClose !== null, 'the matched message row is drawn')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => bar.waitFor({ state: 'detached' }))
            yield* Effect.promise(() => page.waitForFunction(() => !CSS.highlights.has('notre-find-current')))
            const afterClose = yield* rowPlace(page, oldWord)
            assert.ok(afterClose !== null, 'the matched message row stays drawn')
            assert.isAtMost(Math.abs(afterClose.top - beforeClose.top), 2, 'the matched message stays at the same offset')
            assert.ok(afterClose.bottom > 0 && afterClose.top < afterClose.paneHeight, 'the matched message stays in view')
            assert.isAtMost(
              Math.abs(afterClose.scrollTop - beforeClose.scrollTop - (afterClose.paneHeight - beforeClose.paneHeight)),
              2,
              'the scrollbar moved only with the pane the bar freed',
            )
          }
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and a 400-message import.
      180_000,
    )

    it.effect(
      'closes while the page around a match loads, lands the reader on it, and keeps the bar closed',
      () =>
        Effect.gen(function* () {
          const session = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname, env: { USER: 'alice' } })
          const { id } = Schema.decodeUnknownSync(WithId)(yield* session.invoke('threads.import', { document: longExported, asNew: true }))
          for (const viewport of viewports) {
            const page = yield* session.openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            const link: Link = { holdFind: false, holdAround: false, held: [], calls: [] }
            const aroundHeld = yield* Deferred.make<void>()
            link.onAround = () => Deferred.doneUnsafe(aroundHeld, Effect.void)
            yield* proxied(page, link)
            yield* Effect.promise(() => page.reload())
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${longMessages}.")`, 60_000)
            link.calls.length = 0
            link.holdAround = true
            yield* pressKey(page, 'ControlOrMeta+f')
            yield* Effect.promise(() => page.locator('[data-find-input]:focus').waitFor({ state: 'visible' }))
            yield* Effect.promise(() => page.keyboard.type(oldWord))
            yield* Deferred.await(aroundHeld).pipe(Effect.timeout('30 seconds'))
            const bar = page.locator('[data-part="thread-find"]')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => bar.waitFor({ state: 'detached' }))
            link.holdAround = false
            yield* Effect.sync(() => {
              for (const send of link.held.splice(0)) send()
            })
            yield* Effect.promise(() =>
              page.waitForFunction(needle => {
                const scroller = document.querySelector('[id^="thread-scroll"]')
                const found = [...document.querySelectorAll('[data-message-id]')].find(each => each.textContent?.includes(needle) === true)
                if (scroller === null || found === undefined) return false
                const box = scroller.getBoundingClientRect()
                const rect = found.getBoundingClientRect()
                return rect.bottom > box.top && rect.top < box.bottom
              }, oldWord),
            )
            assert.strictEqual(yield* Effect.promise(() => bar.count()), 0, 'the bar stays closed')
            yield* Effect.promise(() => page.waitForFunction(() => !CSS.highlights.has('notre-find-current')))
          }
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})
