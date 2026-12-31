import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, openThreads, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The Threads panel pins its toolbar (New thread, Add project, Display, Select threads, All threads)
 * together with the Search threads input at the top of the scrolling list on desktop, while keeping
 * the phone's top toolbar / scrolling rows / bottom bar layout intact.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 720 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
const Created = Schema.Struct({ id: Schema.String })

describe('web: sticky toolbar and search in the Threads panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect('keeps New thread, Add project, Display, Select threads, All threads and Search pinned while scrolling', () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sticky-toolbar-' })
        const workspace = path.join(root, 'demo-project')
        yield* fs.makeDirectory(workspace, { recursive: true })

        const session = yield* openSession(JSON.stringify([{ text: ['Done.'] }]), {
          devArgs: ['--project', workspace],
          env: { NOTRECODE_TRUST_ALL: '1' },
          lastFolder: workspace,
        })
        yield* session.invoke('projects.add', { path: workspace })
        for (let index = 1; index <= 24; index++) {
          const created = yield* Effect.flatMap(
            session.invoke('threads.create', { title: `Sticky check thread ${String(index).padStart(2, '0')}`, project: workspace }),
            Schema.decodeUnknownEffect(Created),
          )
          yield* session.invoke('messages.send', { thread: created.id, parts: [{ _tag: 'Text', text: `Turn ${index}` }] })
        }

        const page = yield* session.open(desktop)
        yield* seeVisible(page, '#thread-list-toolbar', 20_000)
        yield* seeVisible(page, '#thread-search', 20_000)
        yield* Effect.promise(() => page.locator('#thread-list [data-thread]').first().waitFor({ state: 'visible', timeout: 20_000 }))

        const measure = () =>
          Effect.promise(() =>
            page.evaluate(() => {
              const list = document.querySelector('#thread-list')
              const head = document.querySelector('[data-list-sticky-head]')
              const toolbar = document.querySelector('#thread-list-toolbar')
              const search = document.querySelector('#thread-search')
              if (!(list instanceof HTMLElement) || !(head instanceof HTMLElement) || !(toolbar instanceof HTMLElement) || !(search instanceof HTMLElement)) {
                return null
              }
              const box = (selector: string) => {
                const element = document.querySelector(selector)
                if (!(element instanceof HTMLElement)) return null
                const rect = element.getBoundingClientRect()
                return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height }
              }
              const hit = (selector: string) => {
                const element = document.querySelector(selector)
                if (!(element instanceof HTMLElement)) return false
                const rect = element.getBoundingClientRect()
                const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
                return target !== null && (element.contains(target) || toolbar.contains(target))
              }
              const style = getComputedStyle(head)
              return {
                scrollTop: list.scrollTop,
                scrollHeight: list.scrollHeight,
                clientHeight: list.clientHeight,
                listTop: list.getBoundingClientRect().top,
                position: style.position,
                backgroundColor: style.backgroundColor,
                head: box('[data-list-sticky-head]'),
                toolbar: box('#thread-list-toolbar'),
                search: box('#thread-search'),
                newThread: box('#new-thread'),
                addProject: box('[data-add-project] button'),
                display: box('#thread-display'),
                select: box('#thread-select-start'),
                filters: box('#thread-filters'),
                newThreadOnTop: hit('#new-thread'),
                filtersOnTop: hit('#thread-filters'),
              }
            }),
          )

        const before = yield* measure()
        assert.isNotNull(before)
        if (before === null) return
        assert.strictEqual(before.position, 'sticky')
        assert.notStrictEqual(before.backgroundColor, 'rgba(0, 0, 0, 0)')
        assert.notStrictEqual(before.backgroundColor, 'transparent')
        assert.isAbove(before.scrollHeight, before.clientHeight, 'list must overflow to test scrolling')

        yield* Effect.promise(() =>
          page.evaluate(() => {
            const list = document.querySelector('#thread-list')
            if (list instanceof HTMLElement) list.scrollTop = 360
          }),
        )
        yield* session.paths.shoot(page, 'thread-list-sticky-head/desktop-scrolled.png')

        const after = yield* measure()
        assert.isNotNull(after)
        if (after === null) return
        assert.isAbove(after.scrollTop, 0, 'list scrolled')
        assert.isNotNull(before.toolbar)
        assert.isNotNull(after.toolbar)
        assert.isNotNull(before.search)
        assert.isNotNull(after.search)
        assert.isNotNull(before.newThread)
        assert.isNotNull(after.newThread)
        assert.isNotNull(before.addProject)
        assert.isNotNull(after.addProject)
        assert.isNotNull(before.display)
        assert.isNotNull(after.display)
        assert.isNotNull(before.select)
        assert.isNotNull(after.select)
        assert.isNotNull(before.filters)
        assert.isNotNull(after.filters)

        if (before.toolbar && after.toolbar) {
          assert.approximately(after.toolbar.top, before.toolbar.top, 1.5, 'toolbar stays pinned at top')
        }
        if (before.search && after.search) {
          assert.approximately(after.search.top, before.search.top, 1.5, 'search stays pinned under toolbar')
        }
        if (before.newThread && after.newThread) assert.approximately(after.newThread.top, before.newThread.top, 1.5)
        if (before.addProject && after.addProject) assert.approximately(after.addProject.top, before.addProject.top, 1.5)
        if (before.display && after.display) assert.approximately(after.display.top, before.display.top, 1.5)
        if (before.select && after.select) assert.approximately(after.select.top, before.select.top, 1.5)
        if (before.filters && after.filters) assert.approximately(after.filters.top, before.filters.top, 1.5)
        assert.isTrue(after.newThreadOnTop, 'New thread stays above scrolled rows')
        assert.isTrue(after.filtersOnTop, 'All threads stays above scrolled rows')

        // Phone layout keeps the toolbar at the top and the search bar at the bottom while rows scroll.
        const mobile = yield* session.open(phone)
        yield* openThreads(mobile, phone)
        yield* seeVisible(mobile, '#thread-list-toolbar', 20_000)
        yield* seeVisible(mobile, '#thread-search', 20_000)
        const phoneLayout = yield* Effect.promise(() =>
          mobile.evaluate(() => {
            const head = document.querySelector('[data-list-sticky-head]')
            const toolbar = document.querySelector('#thread-list-toolbar')?.getBoundingClientRect()
            const rows = document.querySelector('[data-list-rows]')?.getBoundingClientRect()
            const bar = document.querySelector('[data-list-bar]')?.getBoundingClientRect()
            if (!(head instanceof HTMLElement) || !toolbar || !rows || !bar) return null
            return {
              headDisplay: getComputedStyle(head).display,
              toolbarBottom: toolbar.bottom,
              rowsTop: rows.top,
              barTop: bar.top,
            }
          }),
        )
        assert.isNotNull(phoneLayout)
        if (phoneLayout !== null) {
          assert.strictEqual(phoneLayout.headDisplay, 'contents')
          assert.isAtMost(phoneLayout.toolbarBottom, phoneLayout.rowsTop + 16)
          assert.isAtLeast(phoneLayout.barTop, phoneLayout.toolbarBottom)
        }
        yield* session.paths.shoot(mobile, 'thread-list-sticky-head/phone-scrolled.png')
        yield* Effect.promise(() => mobile.close())
        yield* Effect.promise(() => page.close())
      }).pipe(Effect.scoped),
    )
  })
})
