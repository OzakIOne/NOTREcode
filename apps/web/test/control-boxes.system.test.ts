import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { runChild } from '@notrecode/kernel-test/child'
import { Effect, FileSystem } from 'effect'
import { desktop, DevSession, fill, listOption, openThreads, paletteRow, phone, press, seeText, seeVisible, SessionLayer } from '@notrecode/web-testing'
import { areTouchTargets, boxOf, everyClaim, isSquareTarget } from './fixtures/boxes.ts'

/**
 * What only a real browser draws of controls whose content is checked in the test process (`thread-list`,
 * `thread-row-actions`, `project-picker`, and the plugins' `accounts-panel` and `new-thread-start-folder`; Settings has
 * `settings-boxes`, the agent menu and WebMCP `agent-boxes`): a row that keeps its height while it is renamed, 44 px
 * targets and sheets as wide as the phone. One session holds them all; each case opens its own pages and closes them, and
 * `everyClaim` names each claim that broke.
 */

/** A scratch git repository with one commit: the folder the where-to-run menu is about. */
const makeRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-boxes-' })
  const git = (...args: ReadonlyArray<string>) =>
    Effect.flatMap(
      runChild({
        command: 'git',
        args: ['-c', 'commit.gpgsign=false', '-c', 'user.name=Boxes', '-c', 'user.email=boxes@notrecode.local', ...args],
        cwd: project,
      }),
      run => (run.exitCode === 0 ? Effect.void : Effect.die(new Error(`git ${args.join(' ')} failed in ${project}: ${run.stderr}`))),
    )
  yield* git('init', '-b', 'main')
  yield* git('commit', '--no-verify', '--allow-empty', '-m', 'base')

  return project
})

/** A thread's own address, drawn: the layout has restored its panels. */
const laidOut = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 20_000 }))

const closing = (page: Page) => Effect.promise(() => page.close())

const script = JSON.stringify(Array.from({ length: 4 }, () => ({ text: ['Done.'] })))

describe('web: the boxes of controls checked in process', () => {
  it.layer(SessionLayer({ script }), { excludeTestServices: true, timeout: '90 seconds' })(it => {
    it.effect(
      'a thread row keeps its height while it is renamed; on a phone it draws no ⋯ and the list’s controls are 44 px targets',
      () =>
        Effect.gen(function* () {
          const { open } = yield* DevSession
          const page = yield* open(desktop)
          yield* laidOut(page)
          yield* fill(page, '#message-draft', 'Boxes thread')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Done.')
          const row = '#threads [data-thread]'
          yield* seeText(page, row, 'Boxes thread')
          const before = (yield* boxOf(page, row)).height
          yield* press(page, `${row} button[id^="select-"]`, 'F2')
          yield* seeVisible(page, '#threads input[aria-label^="Rename "]')
          const renaming = (yield* boxOf(page, row)).height
          yield* closing(page)

          const small = yield* open(phone)
          yield* openThreads(small, phone)
          yield* seeVisible(small, row)
          const isDrawn = (selector: string) => Effect.promise(() => small.locator(selector).first().isVisible())
          yield* seeVisible(small, '#phone-nav-new')
          const claims = {
            'the row does not grow while it is renamed': yield* Effect.exit(Effect.sync(() => assert.strictEqual(renaming, before))),
            'no ⋯ on a phone row': yield* Effect.exit(Effect.map(isDrawn(`${row} [data-row-actions] > span`), drawn => assert.isFalse(drawn))),
            // New is the bar's floating button on a phone, so the head draws no second one.
            'the head hides its New': yield* Effect.exit(Effect.map(isDrawn('#new-thread'), drawn => assert.isFalse(drawn))),
            'Filters is a target': yield* Effect.exit(areTouchTargets(small, '#thread-filters')),
            'Display is a target': yield* Effect.exit(areTouchTargets(small, '#thread-display')),
          }
          // The label around the box is what a thumb hits, and it holds the checkbox.
          yield* listOption(small, 'select')
          yield* everyClaim({
            ...claims,
            'the checkbox’s label is a target': isSquareTarget(small, '#threads [data-pick]'),
            'the label holds the checkbox': Effect.promise(() => small.locator('#threads [data-pick]').first().getByRole('checkbox').count()).pipe(
              Effect.map(count => assert.strictEqual(count, 1)),
            ),
          })
          yield* closing(small)
        }),
      30_000,
    )

    it.effect(
      'Check again moves nothing in the AI accounts panel, and an account row is a 44 px target on a phone',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          yield* invoke('accounts.add', { id: 'copilot-boxes', kind: 'copilot', displayName: 'Copilot' })
          // The first check, asked here: the page's own is the status bar's, once at its mount. The press below is the second.
          yield* invoke('accounts.status', { account: 'copilot-boxes' })
          const page = yield* open(desktop)
          yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
          yield* seeVisible(page, '[data-account-open="copilot-boxes"]')
          yield* Effect.promise(() => page.locator('[data-account-open="copilot-boxes"]').click())
          yield* seeVisible(page, '[data-detail-head="copilot-boxes"] [data-status="Unconfirmed"]')
          // Every place the column starts at from the press on: a line that shows only while it checks would push it too.
          yield* Effect.promise(() =>
            page.evaluate(() => {
              const column = document.querySelector('[data-column="detail"]')
              const head = document.querySelector('[data-detail-head="copilot-boxes"]')
              if (column === null || head === null) return
              const read = () => {
                const at = `${head.querySelector('[data-status]')?.getAttribute('data-status') ?? ''}@${Math.round(column.getBoundingClientRect().top)}`
                const seen = (document.body.dataset['seen'] ?? '').split('|').filter(entry => entry !== '')
                if (seen.at(-1) !== at) document.body.dataset['seen'] = [...seen, at].join('|')
              }
              read()
              new MutationObserver(read).observe(head, { subtree: true, childList: true, attributes: true, characterData: true })
            }),
          )
          yield* Effect.promise(() => page.locator('[data-header-menu]').click())
          yield* Effect.promise(() => page.locator('[data-panel-menu] [data-menu-item="check"]').click())
          yield* Effect.promise(() =>
            page.waitForFunction(() => /Checking…@\d+\|Unconfirmed/u.test(document.body.dataset['seen'] ?? ''), undefined, { timeout: 20_000 }),
          )
          const seen = (yield* Effect.promise(() => page.evaluate(() => document.body.dataset['seen'] ?? ''))).split('|')
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* everyClaim({
            'no line pushes the panel down': Effect.sync(() => assert.strictEqual(new Set(seen.map(entry => entry.split('@')[1])).size, 1, seen.join(' '))),
            'the account row is a target': areTouchTargets(page, '[data-account-open="copilot-boxes"]'),
          })
          yield* closing(page)
        }),
      30_000,
    )

    it.effect(
      'a phone draws the folder and where-to-run menus as sheets as wide as the screen, with 44 px rows',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const project = yield* makeRepository
          yield* invoke('projects.add', { path: project })
          const page = yield* open(phone)
          const row = '[data-part="start-bar-row"]'
          const spansThePhone = (selector: string) =>
            Effect.gen(function* () {
              const box = yield* boxOf(page, selector)
              assert.approximately(box.x, 0, 1, `${selector} starts at the screen’s left edge`)
              assert.approximately(box.x + box.width, phone.width, 1, `${selector} ends at its right edge`)
            })
          yield* seeVisible(page, `${row} [data-project-chip]`)
          yield* Effect.promise(() => page.locator(`${row} [data-project-chip]`).tap())
          const pick = `[data-folder-option^="pick:"][data-folder-option$="${project.slice(project.lastIndexOf('/'))}"]`
          yield* seeVisible(page, pick)
          const folderSheet = yield* Effect.exit(spansThePhone('[data-project-picker="choose"]'))
          yield* Effect.promise(() => page.locator(pick).tap())
          yield* seeVisible(page, `${row} button[data-start-where]`)
          yield* Effect.promise(() => page.locator(`${row} button[data-start-where]`).tap())
          yield* everyClaim({
            'the folder sheet': folderSheet,
            'the where-to-run sheet': spansThePhone('#thread-start-where-popup'),
            'the where-to-run rows': areTouchTargets(page, '[data-where-option="mode:folder"]'),
          })
          // iOS soft keyboard: the search field stays inside the visible viewport above the keyboard.
          yield* Effect.promise(() =>
            page.evaluate(() => {
              const root = document.documentElement
              root.dataset.keyboard = ''
              root.style.setProperty('--app-top', '0px')
              root.style.setProperty('--app-height', '460px')
              root.style.setProperty('--keyboard-inset', '384px')
            }),
          )
          const searchOverKeyboard = yield* boxOf(page, '#thread-start-where-search')
          const sheetOverKeyboard = yield* boxOf(page, '#thread-start-where-popup')
          assert.isAtLeast(searchOverKeyboard.y, 0, 'the where search stays below the top edge when the keyboard is up')
          assert.isAtMost(searchOverKeyboard.y + searchOverKeyboard.height, 460, 'the where search stays above the iOS keyboard')
          assert.isAtMost(sheetOverKeyboard.y + sheetOverKeyboard.height, 460, 'the where sheet stays above the iOS keyboard')
          yield* Effect.promise(() =>
            page.evaluate(() => {
              const root = document.documentElement
              delete root.dataset.keyboard
              root.style.removeProperty('--app-top')
              root.style.removeProperty('--app-height')
              root.style.removeProperty('--keyboard-inset')
            }),
          )
          // Layer discipline: tapping outside the open sheet on an underlying control only dismisses the sheet.
          const outsideTarget = yield* Effect.promise(() =>
            page.evaluate(() => {
              const popup = document.querySelector('#thread-start-where-popup')?.getBoundingClientRect()
              const candidates = [document.querySelector('#message-draft'), document.querySelector('[data-part="start-bar-row"] button[data-start-host]')]
              for (const node of candidates) {
                const box = node?.getBoundingClientRect()
                if (box !== undefined && box.width > 0 && box.height > 0 && (popup === undefined || box.top + box.height / 2 < popup.top)) {
                  return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
                }
              }
              return { x: 20, y: 20 }
            }),
          )
          yield* Effect.promise(() => page.touchscreen.tap(outsideTarget.x, outsideTarget.y))
          yield* Effect.promise(() => page.locator('#thread-start-where-popup').waitFor({ state: 'hidden', timeout: 5_000 }))
          const leaked = yield* Effect.promise(() =>
            page.evaluate(() => ({
              hostOpen: document.querySelector('#thread-start-host-popup') !== null,
              draftFocused: document.activeElement?.id === 'message-draft',
            })),
          )
          assert.isFalse(leaked.hostOpen, 'tapping outside does not open the underlying host menu')
          assert.isFalse(leaked.draftFocused, 'tapping outside does not focus the underlying message draft')
          yield* closing(page)
        }).pipe(Effect.scoped),
      30_000,
    )

    it.effect('no case left an error on a page', () =>
      Effect.gen(function* () {
        const { pageErrors } = yield* DevSession
        assert.deepStrictEqual(pageErrors, [])
      }),
    )
  })
})
