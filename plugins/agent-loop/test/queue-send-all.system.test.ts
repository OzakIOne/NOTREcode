import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Console, Effect, FileSystem, Path, Schema } from 'effect'
import {
  desktop,
  fill,
  liveTimeout,
  openLiveSession,
  closeStatus,
  openQueue,
  openSession,
  phone,
  platform,
  press,
  seeAttached,
  seeCount,
  seeGone,
  seeText,
  seeVisible,
} from '@notrecode/web-plugin/testing'

/**
 * The queue's Send all (owner 2026-12-23: "a way to send the whole queue at once? a button near these maybe"). One press
 * sends every queued message into the running turn, in the queue's order and with its picture, and says so at once,
 * before a row leaves; more presses send nothing twice. A message taken back to edit returns to the place it had. A
 * Codex turn reads nothing until it ends: there everything stays queued, the row says why, and the button goes away.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `queue-send-all/{desktop,phone}-*.png`.
 */

const group = '[data-queue-action="merge-all"]'
const sendAll = '[data-queue-action="send-all"]'
const keys = '[data-part="queue-send-all-keys"]'
const texts = ['read the logs first', 'then look at this chart', 'last, write the summary']

/** A small picture, pasted into the message box as a screenshot is. */
const pastePicture = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 240
      canvas.height = 150
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no 2d canvas')
      context.fillStyle = '#3b6fe0'
      context.fillRect(0, 0, 240, 150)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (blob === null) throw new Error('no png')
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob], 'chart.png', { type: 'image/png' }))
      document.querySelector<HTMLTextAreaElement>('#message-draft')?.focus()
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }),
  )

/**
 * Queues one message from the message box, and waits until its row is stored. A picture is pasted after the words, as a
 * person does: the paste names it in the draft and leaves the caret past that name. Typed to its end instead, the name
 * is a mention being completed, and Enter belongs to the mention list.
 */
const queue = (page: Page, text: string, picture = false) =>
  Effect.gen(function* () {
    yield* fill(page, '#message-draft', text)
    if (picture) {
      yield* pastePicture(page)
      yield* seeAttached(page, '#attachment-tray [data-part="pending-file"] img')
    }
    yield* press(page, '#message-draft', 'Enter')
    yield* openQueue(page)
    yield* seeVisible(page, `[data-queued]:has-text("${text}")`, 10_000)
  })

/** The queue's messages, top first, by the words above that each row holds. */
const drawnOrder = (page: Page) =>
  Effect.map(
    Effect.promise(() => page.locator('[data-queued]').allInnerTexts()),
    rows => rows.map(row => texts.findIndex(text => row.includes(text))),
  )

/**
 * Presses Send all three times in one go, then reads the button and the rows at each frame until the press shows or the
 * rows are gone without a word. The time is printed, not judged: a loaded host draws its frames late.
 */
const pressThrice = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(
      selector =>
        new Promise<{ readonly button: string; readonly going: number; readonly millis: number }>(resolve => {
          const button = document.querySelector<HTMLElement>(selector)
          const from = performance.now()
          for (const _ of [1, 2, 3]) button?.click()
          const read = () => {
            const said = document.querySelector<HTMLElement>(selector)?.innerText ?? ''
            const millis = Math.round(performance.now() - from)
            if (!said.includes('Sending') && document.querySelector('[data-queued]') !== null && millis < 10_000) return requestAnimationFrame(read)
            return resolve({ button: said, going: document.querySelectorAll('[data-queued][data-taking]').length, millis })
          }
          requestAnimationFrame(read)
        }),
      sendAll,
    ),
  )

/**
 * What the empty message box says, as drawn: its words, whether they are whole, how wide its panel is, and the box itself,
 * which longer words must not move.
 */
const emptyBox = (page: Page) =>
  Effect.promise(() =>
    page.locator('#message-draft').evaluate(field => {
      const drawn = getComputedStyle(field, '::before')
      const name = /^attr\((.+)\)$/u.exec(drawn.content)?.[1]
      const words = name === undefined ? drawn.content.replace(/^"|"$/gu, '') : (field.getAttribute(name) ?? '')
      const ruler = document.createElement('span')
      ruler.textContent = words
      ruler.style.cssText = `position:fixed;visibility:hidden;white-space:nowrap;font:${drawn.font};letter-spacing:${drawn.letterSpacing}`
      document.body.append(ruler)
      const needs = ruler.getBoundingClientRect().width
      ruler.remove()
      let panel = field.parentElement
      while (panel !== null && getComputedStyle(panel).containerType !== 'inline-size') panel = panel.parentElement
      const box = document.querySelector('#composer')?.getBoundingClientRect()
      return {
        words,
        whole: Number.parseFloat(drawn.width) >= needs - 1,
        panel: panel?.clientWidth ?? 0,
        needs: Math.round(needs),
        box: { top: Math.round(box?.top ?? 0), height: Math.round(box?.height ?? 0) },
      }
    }),
  )

const namesKeys = /^Type to queue a message, or press (?:⌘|Ctrl) Enter to send all 3 now$/u
const noKeys = 'Queue a message for after this turn'

/** How many of the pixels in the button's middle column, 30 above and below its centre, a tap on would press it. */
const thumbReach = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.locator(selector).evaluate(node => {
      const at = node.getBoundingClientRect()
      const middle = at.top + at.height / 2
      return Array.from({ length: 60 }, (_, step) => middle - 30 + step).filter(y => node.contains(document.elementFromPoint(at.left + at.width / 2, y))).length
    }),
  )

/**
 * Presses the first row's "…" and reads its menu at each frame until it stands against its button, or 5 s have gone:
 * how far it ended from the button, and in how many frames it was drawn while the kit had not placed it yet (the page's
 * top left corner, on a phone for a frame or two).
 */
const openMore = (page: Page) =>
  Effect.promise(async () => {
    const reading = page.evaluate(
      () =>
        new Promise<{ readonly gap: number; readonly side: number; readonly astray: number }>(resolve => {
          const from = performance.now()
          let astray = 0
          const read = () => {
            // The page draws other menus, closed: the open one is the one that holds this entry.
            const menu = document.querySelector('[data-queue-more="edit"]')?.closest<HTMLElement>('[data-menu-popup]')
            const popup = menu?.getBoundingClientRect()
            const button = document.querySelector('[data-queue-action="more"][aria-expanded="true"]')?.getBoundingClientRect()
            const drawn = menu?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === true
            if (drawn && menu.closest<HTMLElement>('[popover]')?.style.getPropertyValue('--anchor-width') === '') astray++
            const gap =
              !drawn || popup === undefined || button === undefined
                ? Number.POSITIVE_INFINITY
                : Math.min(Math.abs(button.top - popup.bottom), Math.abs(popup.top - button.bottom))
            const side = popup === undefined || button === undefined ? Number.POSITIVE_INFINITY : Math.abs(popup.right - button.right)
            if ((gap > 16 || side > 16) && performance.now() - from < 5_000) return requestAnimationFrame(read)
            return resolve({ gap, side, astray })
          }
          requestAnimationFrame(read)
        }),
    )
    const [menu] = await Promise.all([reading, page.locator('[data-queued]').first().locator('[data-queue-action="more"]').click()])
    return menu
  })

const Created = Schema.Struct({ id: Schema.String })

describe('web: the whole queue sent at once', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each([desktop, phone])(
      '$name: one press sends every queued message once, a picture too, in order; an edited one kept its place',
      viewport =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const gate = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'queue-send-all-' }), 'gate')
          const script = JSON.stringify([
            {
              match: 'Hold',
              toolCalls: [
                {
                  name: 'shell_run',
                  params: { command: `while [ ! -e ${gate} ] && [ -d ${path.dirname(gate)} ]; do sleep 0.05; done`, description: 'Run the test suite' },
                },
              ],
            },
            { text: ['Read them all.'] },
          ])
          yield* Effect.addFinalizer(() => fs.writeFileString(gate, '').pipe(Effect.ignore))
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'queue-send-all'), { recursive: true })
          const { invoke, open, pageErrors, paths } = yield* openSession(script, {
            devArgs: ['--project', project],
            artifacts: path.join(project, 'artifacts'),
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'] }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          // The command stays in the turn however slow the host is: by default it leaves it after 30 s.
          yield* invoke('config.set', { key: 'tools.shellDetachAfterMs', value: 0 })
          const page = yield* open(viewport)
          const shoot = (name: string) => paths.shoot(page, `queue-send-all/${viewport.name}-${name}.png`)
          // The test's own limit names no step: on a slow host the last line printed says where the time went.
          const reached = (step: string) => Console.log(`queue-send-all ${viewport.name}: ${step} at ${Math.round(performance.now() / 1000)} s`)
          yield* reached('page open')
          yield* seeVisible(page, '#message-draft', 30_000)
          yield* fill(page, '#message-draft', 'Hold')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeVisible(page, '[data-part="composer-dock"] [data-part="working-items"] [data-part="working-detail"]', 30_000)
          yield* reached('turn running')
          yield* queue(page, texts[0] ?? '')
          assert.strictEqual(yield* Effect.promise(() => page.locator(sendAll).count()), 0, 'one message has its own Send now')
          const before = yield* emptyBox(page)
          assert.strictEqual(before.words, noKeys, 'one message is not a queue to send at once')
          yield* queue(page, texts[1] ?? '', true)
          yield* queue(page, texts[2] ?? '')
          assert.deepStrictEqual(yield* drawnOrder(page), [0, 1, 2])

          yield* reached('three queued')
          // The first one goes back to the message box and is queued again: it stands first, as before.
          const first = page.locator('[data-queued]').first()
          if (viewport.touch === true) {
            const menu = yield* openMore(page)
            assert.strictEqual(menu.astray, 0, 'the menu is never drawn before it has its place')
            // It opens from its own button, not from a corner of the page.
            assert.isAtMost(menu.gap, 16, 'the menu stands against its button')
            assert.isAtMost(menu.side, 16, 'the menu ends where its button ends')
            yield* shoot('04-menu')
            yield* Effect.promise(() => page.locator('[data-queue-more="edit"]').click())
          } else {
            // At rest a row shows Send now alone; pointed at, it shows the rest without moving anything.
            const seen = () => first.locator('[data-queue-action="edit"]').evaluate(node => Number(getComputedStyle(node.parentElement ?? node).opacity))
            yield* Effect.promise(() => page.mouse.move(1, 1))
            assert.strictEqual(yield* Effect.promise(seen), 0, 'the pencil is not drawn at rest')
            yield* Effect.promise(() => first.locator('[data-queue-action="edit"]').click())
          }
          yield* seeGone(page, `[data-queued]:has-text("${texts[0]}")`)
          yield* queue(page, `${texts[0]}, all of them`)
          assert.deepStrictEqual(yield* drawnOrder(page), [0, 1, 2], 'an edited message returns to its place')

          yield* reached('edited one queued again')
          yield* seeVisible(page, sendAll, 5_000)
          const showsKeys = yield* Effect.promise(() => page.locator(keys).evaluate(node => node.checkVisibility()))
          if (viewport.touch === true) {
            // The button is drawn lower than a thumb needs; what counts is the height that answers it.
            assert.isAtLeast(yield* thumbReach(page, sendAll), 43, 'a thumb reaches it')
            assert.isFalse(showsKeys, 'a phone has no Cmd or Ctrl key, so it names none')
          } else assert.isTrue(showsKeys, 'the button names its shortcut')
          // The thread's line reads the count a moment after the queue changed.
          yield* seeText(page, '[data-part="line-counts"]', '3 queued')
          // The picture's count stands on its message's line, not above it.
          const middles = yield* Effect.promise(() =>
            page.locator('[data-queued]:has([data-queue-carries])').evaluate(row =>
              ['[data-queue-carries]', '[data-queue-action="steer"]'].map(selector => {
                const box = row.querySelector(selector)?.getBoundingClientRect()
                return box === undefined ? 0 : box.top + box.height / 2
              }),
            ),
          )
          assert.approximately(middles[0] ?? 0, middles[1] ?? 99, 1, 'the picture count is on the line of its row')
          // The mouse still rests on the pencil it pressed, whose tooltip lies over the button.
          yield* Effect.promise(() => page.mouse.move(1, 1))
          yield* seeGone(page, '[role="tooltip"]:visible')
          yield* seeText(page, sendAll, 'Send all now')
          const box = yield* emptyBox(page)
          assert.isTrue(box.whole, 'the empty box says it whole')
          assert.deepStrictEqual(box.box, before.box, 'the longer words move nothing')
          if (viewport.touch === true) assert.strictEqual(box.words, noKeys, 'no shortcut where there is no such key')
          else assert.match(box.words, namesKeys)
          yield* shoot('01-queued')
          yield* Effect.promise(() => page.setViewportSize({ width: viewport.touch ? 390 : 1280, height: 850 }))
          const undo = '[data-queue-action="split"]'
          yield* seeVisible(page, group, 5000)
          const pause = '[data-queue-action="pause"]'
          const resume = '[data-queue-action="resume"]'
          assert.strictEqual(yield* Effect.promise(() => page.locator(group).getAttribute('data-tip')), 'Send these messages together in the next turn.')
          yield* seeText(page, group, 'Merge all')
          const position = (selector: string) =>
            Effect.promise(() =>
              page.locator(selector).evaluate(node => {
                const box = node.getBoundingClientRect()
                return { right: box.right, height: box.height }
              }),
            )
          const resting = yield* position(pause)
          assert.strictEqual(resting.height, (yield* position(group)).height)
          if (viewport.touch) assert.isAtLeast(yield* thumbReach(page, pause), 44)
          yield* Effect.promise(() => page.locator(pause).click())
          yield* seeVisible(page, resume, 5000)
          assert.deepStrictEqual(yield* position(resume), resting)
          if (viewport.touch) assert.isAtLeast(yield* thumbReach(page, resume), 44)
          yield* Effect.promise(() => page.locator(resume).click())
          yield* seeVisible(page, group, 5000)
          yield* Effect.promise(() => page.locator(group).click())
          yield* seeCount(page, '[data-queue-grouped]', 3)
          yield* seeText(page, undo, 'Split')
          assert.strictEqual(yield* Effect.promise(() => page.locator(undo).getAttribute('data-tip')), 'Give each message its own turn.')
          yield* shoot('06-grouped')
          yield* Effect.promise(() => page.locator(undo).click())
          yield* seeVisible(page, group, 5000)
          yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
          if (viewport.touch !== true) {
            for (const width of [1100, 1000, 900, 800]) {
              yield* Effect.promise(() => page.setViewportSize({ width, height: viewport.height }))
              const narrow = yield* emptyBox(page)
              yield* reached(`${width} px window, ${narrow.panel} px panel, ${narrow.needs} px of words: "${narrow.words}"`)
              assert.isTrue(narrow.whole, `whole in a ${narrow.panel} px panel`)
              assert.strictEqual(namesKeys.test(narrow.words), narrow.panel >= 544, `the shortcut only where it fits: ${narrow.panel} px`)
              assert.strictEqual(narrow.box.height, before.box.height, `the box keeps its height in a ${narrow.panel} px panel`)
            }
            yield* shoot('05-narrow')
            yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
          }

          const pressed = yield* pressThrice(page)
          assert.include(pressed.button, 'Sending', 'the press shows before the rows leave')
          assert.strictEqual(pressed.going, 3, 'on every row')
          yield* reached(`"Sending…" ${pressed.millis} ms after the press`)
          yield* seeCount(page, '[data-queued]', 0)
          yield* reached('all sent')
          for (const text of texts) yield* seeText(page, '#messages', text)
          const said = yield* Effect.promise(() => page.locator('#messages').innerText())
          for (const text of texts) assert.strictEqual(said.split(text).length - 1, 1, `"${text}" was sent once`)
          const at = texts.map(text => said.indexOf(text))
          assert.deepStrictEqual(
            at,
            at.toSorted((one, other) => one - other),
            'they stand in the queue’s order',
          )
          yield* seeAttached(page, '#messages [data-part="inline-image"] img')
          // The command still runs: all three wait for the next step, and none of them says it goes or was refused.
          yield* seeGone(page, '#messages :text("Sending…")')
          assert.notInclude(yield* Effect.promise(() => page.locator('#messages').innerText()), 'It waits for the turn')
          // One line speaks for the three, a press that would change nothing is not offered, and nothing is counted as queued.
          yield* seeText(page, '#messages [data-part="steer-detail"]', '3 messages sent. The agent reads them at its next step.')
          yield* seeCount(page, '#messages [data-part="steer-status"]', 1)
          yield* seeCount(page, '#messages [data-part="steer-send-now"]', 0)
          const cut = yield* Effect.promise(() =>
            page.locator('#messages [data-part="steer-detail"]').evaluate(node => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight),
          )
          assert.isFalse(cut, 'the line is read whole, on a phone too')
          const inset = yield* Effect.promise(() =>
            page.locator('#messages [data-part="steer-status"]').evaluate(node => {
              const words = node.querySelector('[data-part="steer-detail"]')?.getBoundingClientRect()
              return words === undefined ? 99 : node.getBoundingClientRect().right - words.right
            }),
          )
          assert.isAtMost(inset, 12, 'the line ends where its message ends, with no room kept for a press that is not offered')
          assert.notInclude(
            yield* Effect.promise(() => page.locator('[data-part="line-counts"]').allInnerTexts()).pipe(Effect.map(all => all.join(' '))),
            'queued',
          )
          // A phone's Status is a sheet over the messages.
          if (viewport.touch === true) yield* closeStatus(page)
          // The pencil's tip was due when the mouse left it: it must not open later, over a row that is gone.
          assert.deepStrictEqual(yield* Effect.promise(() => page.locator('[role="tooltip"]:visible').allInnerTexts()), [], 'no tip stays behind')
          yield* shoot('02-sent')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server and Chromium, a held command, and messages queued one after another.
      180_000,
    )

    it.effect(
      'desktop: a Codex turn reads none until it ends, so all stay queued, the row says why and the button goes away',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'queue-send-all-codex-' })
          const bin = path.join(scratch, 'bin')
          const gate = path.join(scratch, 'gate')
          yield* fs.makeDirectory(bin)
          yield* fs.makeDirectory(path.join(scratch, 'work'))
          // A `codex` that says nothing until the gate is there, then ends: its turn runs for as long as the test needs.
          yield* fs.writeFileString(path.join(bin, 'codex'), `#!/bin/sh\nwhile [ ! -e '${gate}' ] && [ -d '${scratch}' ]; do sleep 0.05; done\nexit 1\n`)
          yield* fs.chmod(path.join(bin, 'codex'), 0o755)
          // Runs before the scratch folder goes: the waiting `codex` ends with the test, also when a check fails.
          yield* Effect.addFinalizer(() => fs.writeFileString(gate, '').pipe(Effect.ignore))
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'queue-send-all'), { recursive: true })
          const { open, pageErrors, invoke, paths } = yield* openLiveSession('[]', {
            artifacts: path.join(project, 'artifacts'),
            devArgs: ['--project', path.join(scratch, 'work')],
            env: {
              HOME: scratch,
              PATH: `${bin}:${globalThis.process.env.PATH ?? ''}`,
              NOTRECODE_WEB_ENABLE: 'agent-runtimes',
              NOTRECODE_WEB_OWNER: '1',
            },
          })
          const thread = (yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title: 'Queue on Codex' }))).id
          yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Hold' }] })
          yield* invoke('agent.run', { threadId: thread, agent: 'codex' })
          for (const text of texts) yield* invoke('agent.queue.add', { threadId: thread, text })
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(thread)}`))
          yield* openQueue(page)
          yield* seeVisible(page, sendAll, 20_000)
          yield* seeVisible(page, '#message-draft[data-send-all-hint]', 20_000)
          // This page may be drawn without layout: what the box is given, not what it draws.
          assert.match((yield* Effect.promise(() => page.locator('#message-draft').getAttribute('data-send-all-hint'))) ?? '', namesKeys)
          yield* press(page, '#message-draft', 'ControlOrMeta+Enter')
          yield* seeVisible(page, '[data-queued] [data-part="queue-reason"]', 20_000)
          yield* seeGone(page, sendAll)
          yield* seeVisible(page, group, 5000)
          assert.deepStrictEqual(yield* drawnOrder(page), [0, 1, 2], 'nothing left the queue')
          // What the turn refused is not offered again: neither as a second press on that row nor in the empty box.
          const refused = '[data-queued]:has([data-queue-action="stop-and-send"])'
          yield* seeText(
            page,
            `${refused} [data-part="queue-reason"]`,
            'This turn can’t take messages while it works. Stop it to send now, or they wait their turn.',
          )
          yield* seeCount(page, `${refused} [data-queue-action="steer"]`, 0)
          yield* seeGone(page, '#message-draft[data-send-all-hint]')
          yield* paths.shoot(page, 'queue-send-all/desktop-03-codex-refused.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
