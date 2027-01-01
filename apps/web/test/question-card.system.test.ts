import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { platform, seeAttached, seeCount, seeText, seeVisible, shootInto } from '@notrecode/web-testing'
import { openLiveSession } from './fixtures/live-app.ts'
import { inBrowser, liveTimeout } from '@notrecode/web-testing/live'
import {
  Asked,
  Created,
  Started,
  agentTools,
  card,
  claudeShim,
  desktop,
  form,
  invoke,
  meta,
  openQuestionCard,
  phone,
  script,
  waitText,
  works,
} from './fixtures/question-card-session.ts'

/**
 * The question card's layout on a batch and a single question, desktop and phone, and the status fold: the card stays
 * under the header and whole on a short window, the run card draws no second card for a batch, and the fold lists every
 * open question. The remount and the second-answer refusal are in `question-card-remount.system.test.ts`.
 */

describe('web: the question card layout and the status fold', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a batch and a single question draw in the card, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const { open, pageErrors } = yield* openQuestionCard()
          // The same session also drives CLI turns: a batch of 3 answered inline (desktop and 390 px) and one question
          // kept on the run card. `NOTRECODE_SCREENSHOTS=1` writes the captures to the tracked `plugins/agent-loop/artifacts/question-form/`.
          const shots = path.resolve(import.meta.dirname, '../../../plugins/agent-loop/artifacts/question-form')
          const shoot = shootInto({ directory: shots })
          const shootRow = shootInto({ directory: path.resolve(import.meta.dirname, '../../../plugins/agent-loop/artifacts/question-row') })
          /** The batch's row in the messages: its words closed, then each question whole, never the call's JSON. */
          const rowTold = Effect.fnUntraced(function* (page: Page, options: { readonly size: string; readonly state: string; readonly words: string }) {
            const row = page.locator(`${card} [data-question-call]`)
            yield* seeText(page, `${card} [data-question-call]`, options.words)
            yield* seeText(page, `${card} [data-question-call]`, '3 questions')
            yield* Effect.promise(() => row.evaluate(node => node.scrollIntoView({ block: 'center' })))
            yield* shootRow(page, `${options.size}-${options.state}.png`)
            yield* Effect.promise(() => row.click())
            yield* seeCount(page, `${card} [data-part="asked-question"]`, 3)
            // A picture has no source until its file is read, and leaves the row shorter than it is.
            yield* Effect.promise(() =>
              page.waitForFunction(
                pictures => [...document.querySelectorAll<HTMLImageElement>(pictures)].every(picture => picture.naturalWidth > 0),
                `${card} [data-answer-pictures] img`,
                { timeout: 10_000 },
              ),
            )
            if (inBrowser) {
              const cut = yield* Effect.promise(() => row.evaluate(node => [...node.children].filter(part => part.scrollWidth > part.clientWidth + 1).length))
              assert.strictEqual(cut, 0, 'the opened head is whole')
            }
            const told = yield* Effect.promise(() => page.locator(card).innerText())
            assert.notInclude(told, '{', 'the opened row holds no JSON')
            assert.strictEqual(yield* Effect.promise(() => page.locator(`${card} [data-question-answer]`).count()), 0, 'nor a second form')
            yield* Effect.promise(() => row.evaluate(node => node.scrollIntoView({ block: 'start' })))
            yield* shootRow(page, `${options.size}-${options.state}-opened.png`)
            yield* Effect.promise(() => row.click())
            yield* seeCount(page, `${card} [data-part="asked-question"]`, 0)
          })
          const captureFiles = Effect.fnUntraced(function* (page: Page, size: string) {
            const item = page.locator('[data-question-item]').first()
            const attach = item.getByRole('button', { name: 'Attach files' })
            const box = yield* Effect.promise(() => attach.boundingBox())
            if (size === 'phone') assert.isAtLeast(box?.height ?? 0, 44)
            yield* Effect.promise(async () => {
              const chooser = page.waitForEvent('filechooser')
              await attach.press('Enter')
              await (await chooser).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('release evidence') })
              await item.getByRole('button', { name: 'Remove notes.txt' }).waitFor()
              await item.locator('[data-question-answer]').evaluate(node => {
                const transfer = new DataTransfer()
                const canvas = document.createElement('canvas')
                const context = canvas.getContext('2d')
                if (context === null) throw new Error('Canvas unavailable')
                context.fillStyle = '#3366cc'
                context.fillRect(0, 0, 300, 150)
                const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1] ?? ''), c => c.charCodeAt(0))
                transfer.items.add(new File([bytes], 'sample.png', { type: 'image/png' }))
                node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
              })
              await item.getByRole('button', { name: 'Remove sample.png' }).waitFor()
              await item.evaluate(node => node.scrollIntoView({ block: 'center' }))
            })
            const capture = shootInto({ directory: path.resolve(import.meta.dirname, '../../../plugins/agent-loop/artifacts/answer-files') })
            for (const colorScheme of ['light', 'dark'] as const) {
              yield* Effect.promise(() => page.emulateMedia({ colorScheme }))
              yield* capture(page, `${size}-${colorScheme}.png`)
            }
          })
          /**
           * A batch as agents really ask it (a paragraph with described choices, a very long question, a short one): each
           * question reads whole, its text and every choice, inside the card's visible room, with no scroll inside the card to
           * reach them (owner, ask 4p8hfqrx). A very long question stops under a fade with Show more, its choices still in view.
           */
          const longBatch = Effect.fnUntraced(function* (page: Page, size: string, threadId: string) {
            yield* show(page, threadId)
            yield* seeVisible(page, form, 45_000)
            yield* waitText(page, `${form} [data-question-status]`, '0 of 3 answered')
            yield* seeText(page, form, 'The review folder still holds')
            yield* Effect.promise(() => page.locator(form).evaluate(element => element.scrollIntoView({ block: 'end' })))
            yield* longShot(page, `${size}-open.png`)
            if (!inBrowser) return
            const fit = yield* Effect.promise(() =>
              page.evaluate(() => {
                const card = document.querySelector<HTMLElement>('[data-question="open"][data-question-batch]')
                const body = card?.querySelector<HTMLElement>('[data-question-body]')
                if (!card || !body) return null
                body.scrollTop = 0
                const room = body.getBoundingClientRect()
                const items = [...body.querySelectorAll<HTMLElement>('[data-question-item]')]
                const cardRect = card.getBoundingClientRect()
                const messages = document.querySelector<HTMLElement>('#messages')?.getBoundingClientRect()
                const waiting = document.querySelector<HTMLElement>('#approval-waiting')?.getBoundingClientRect()
                return {
                  waitingBottom: Math.round(waiting === undefined || waiting.height === 0 ? 0 : waiting.bottom),
                  messages: Math.round(messages === undefined ? 0 : Math.max(0, Math.min(messages.bottom, cardRect.top) - Math.max(messages.top, 0))),
                  room: Math.round(room.height),
                  items: items.map(item => Math.round(item.getBoundingClientRect().height)),
                  toChoices: items.map(item => {
                    const choices = [...item.querySelectorAll<HTMLElement>('[data-question-choice]')]
                    const last = choices.at(-1)
                    return last === undefined ? 0 : Math.round(last.getBoundingClientRect().bottom - item.getBoundingClientRect().top)
                  }),
                  firstBottom: Math.round(
                    Math.max(
                      0,
                      ...[...(items[0]?.querySelectorAll<HTMLElement>('[data-question-choice]') ?? [])].map(choice => choice.getBoundingClientRect().bottom),
                    ),
                  ),
                  roomBottom: Math.round(room.bottom),
                  cardTop: Math.round(cardRect.top),
                  cardBottom: Math.round(cardRect.bottom),
                  viewport: window.innerHeight,
                }
              }),
            )
            // Told at the end of the test, with the other size's: one run measures both.
            if (fit === null) return void misfits.push(`${size}: no batch card`)
            yield* Effect.logInfo(`question fit ${size}: ${JSON.stringify(fit)}`)
            // Its text and every choice; the own-answer box under them may wait below the fold.
            for (const [index, height] of fit.toChoices.entries())
              if (height > fit.room + 1)
                misfits.push(
                  `${size}: question ${String(index + 1)} is ${String(height)} px to its last choice in ${String(fit.room)} px of room (${JSON.stringify(fit)})`,
                )
            if (fit.firstBottom > fit.roomBottom + 1) misfits.push(`${size}: the first question is cut at rest (${JSON.stringify(fit)})`)
            // The messages keep a strip above the form: the thread's line and the question's own row stay reachable.
            if (fit.messages < 48) misfits.push(`${size}: the messages keep ${String(fit.messages)} px (${JSON.stringify(fit)})`)
            // The run's line ("Waiting for your answers") stays whole above the card, not under its head.
            if (fit.waitingBottom > fit.cardTop + 1) misfits.push(`${size}: the card covers the run's line (${JSON.stringify(fit)})`)
            if (fit.cardTop < 0 || fit.cardBottom > fit.viewport) misfits.push(`${size}: the card leaves the screen (${JSON.stringify(fit)})`)
            // The very long question: its text stops under a fade, its choices in view; Show more reads it all.
            const long = page.locator('[data-question-item]').nth(1)
            yield* Effect.promise(() => long.evaluate(node => node.scrollIntoView({ block: 'nearest' })))
            yield* seeVisible(page, '[data-question-item] [data-question-choice="Run it weekly"]', 10_000)
            yield* longShot(page, `${size}-long.png`)
            const more = long.locator('[data-question-more]')
            if ((yield* Effect.promise(() => more.count())) !== 1) return void misfits.push(`${size}: the very long question offers no Show more`)
            yield* Effect.promise(() => more.click())
            yield* seeText(page, '[data-question-item] [data-question-more]', 'Show less')
            yield* seeText(page, '[data-question-item]', 'Step 14:')
          })
          const misfits: Array<string> = []
          const longShot = shootInto({ directory: path.resolve(import.meta.dirname, '../../../plugins/agent-loop/artifacts/question-fit') })
          const first = yield* open(desktop)
          const server = yield* meta(first, 'notrecode-server')
          const token = yield* meta(first, 'notrecode-token')
          const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
          // Light, as the before pictures: the installation's theme mode "system" followed the host's dark scheme.
          yield* call('config.set', { key: 'web.theme', value: { mode: 'light', name: 'default' }, scope: 'installation' })
          yield* Effect.promise(() => first.reload({ timeout: 120_000 }))
          const show = (target: Page, threadId: string) =>
            Effect.promise(() => target.goto(`${target.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(threadId)}`, { timeout: 120_000 }))
          const startTurn = (text: string) =>
            Effect.gen(function* () {
              const threadId = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: text }))).id
              yield* call('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text }] })
              const run = yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId, agent: 'claude-code' }))

              return { threadId, runId: run.runId }
            })

          const batch = yield* startTurn('ask batch')
          yield* show(first, batch.threadId)
          yield* seeVisible(first, form, 45_000)
          yield* seeText(first, form, 'Which database?')
          yield* seeText(first, form, 'Which runtime?')
          yield* seeText(first, form, 'Which cache?')
          // Over the message box the thread's line says who asks and how many; the form's foot counts the answers.
          yield* waitText(first, `${form} [data-question-status]`, '0 of 3 answered')
          yield* waitText(first, `${form} [data-question-skip-form]`, 'Skip all')
          assert.strictEqual(yield* Effect.promise(() => first.locator(form).count()), 1, 'one form holds the batch')
          assert.strictEqual(
            yield* Effect.promise(() => first.locator(`${form} [data-question-answer]`).count()),
            3,
            'all three questions render their choices and own-answer field in the one card',
          )
          assert.strictEqual(
            yield* Effect.promise(() => first.getByRole('button', { name: 'Answer', exact: true }).count()),
            0,
            'the run card offers no Answer button that would open a side panel or do nothing in the thread',
          )
          if (inBrowser) {
            // Only the run card's nodes that are drawn count: a node the form card hides (display: none) is not a second card.
            // Every match is named in the message, drawn or not, so a red run says which node it is.
            const runCards = yield* Effect.promise(() =>
              first.locator('[id^="approval-title"], [id="approval"]').evaluateAll(nodes =>
                nodes.map(node => {
                  const box = node.getBoundingClientRect()
                  const state = box.width > 0 && box.height > 0 ? 'drawn' : 'hidden'
                  return `${node.id} ${state}: ${(node.textContent ?? '').trim().slice(0, 48)}`
                }),
              ),
            )
            assert.deepStrictEqual(
              runCards.filter(line => line.includes(' drawn: ')),
              [],
              `the run card draws no second card for the batch: the form card is the one card (matches: ${runCards.join(' | ') || 'none'})`,
            )
          }
          yield* rowTold(first, { size: 'desktop', state: 'waiting', words: 'Waiting for you' })
          yield* Effect.promise(() => first.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(first, 'batch-desktop-01-open.png')
          yield* Effect.promise(() => first.setViewportSize({ width: 1280, height: 800 }))
          const items = first.locator('[data-question-item]')
          yield* Effect.promise(() => items.nth(0).locator('[data-question-choice="SQLite"]').click())
          // The file picker and the 44 px target need a layout: a real browser's run proves them (`NOTRECODE_LIVE_IN_BROWSER=1`).
          if (inBrowser) yield* captureFiles(first, 'desktop')
          // Chosen, then skipped: the choice stays a draft and is not sent.
          yield* Effect.promise(() => items.nth(1).locator('[data-question-choice="Node"]').click())
          yield* Effect.promise(() => items.nth(1).locator('[data-question-skip]').click())
          yield* seeText(first, '[data-question-item]', 'Skipped')
          yield* Effect.promise(() => items.nth(2).locator('notre-composer-editor').click())
          yield* Effect.promise(() => first.keyboard.type('Redis'))
          yield* seeVisible(first, '[data-question-submit]:not([disabled])', 10_000)
          yield* shoot(first, 'batch-desktop-02-filled.png')
          yield* Effect.promise(() => first.locator('[data-question-submit]').click())
          yield* waitText(first, '#messages', 'answers:')
          yield* seeAttached(first, '#run-state[data-state="completed"]')
          if (inBrowser) yield* seeText(first, '#messages', 'release evidence')
          yield* seeText(first, '#messages', '"Which runtime?":""')
          yield* seeText(first, '#messages', '"Which cache?":"Redis"')
          yield* shoot(first, 'batch-desktop-03-answered.png')
          yield* rowTold(first, { size: 'desktop', state: 'answered', words: '1 skipped' })

          const single = yield* startTurn('ask single')
          yield* show(first, single.threadId)
          // One question is the form above the box, as a batch of one: the run card only says where the answer is.
          yield* seeVisible(first, '[data-question="open"] [data-question-own-answer]', 45_000)
          yield* waitText(first, '[id^="approval-waiting"]', 'Waiting for your answers')
          assert.strictEqual(
            yield* Effect.promise(() => first.locator('[id^="approval-title"]').count()),
            0,
            'the run card draws no question of its own while the form above the box draws it',
          )
          assert.strictEqual(
            yield* Effect.promise(() => first.locator('[data-question="waiting"] [data-question-answer]').count()),
            0,
            'the timeline card draws no second answer form for the single question',
          )
          // The in-process page's DragEvent carries no files (happy-dom: `DragEvent = Event`): a real browser's run proves the drop.
          if (inBrowser) {
            yield* Effect.promise(() =>
              first.locator('[data-question="open"] [data-question-answer]').evaluate(node => {
                const transfer = new DataTransfer()
                transfer.items.add(new File(['ship evidence'], 'release.txt', { type: 'text/plain' }))
                node.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
              }),
            )
            yield* seeVisible(first, '[data-question="open"] button[aria-label="Remove release.txt"]', 10_000)
          }
          yield* Effect.promise(() =>
            first.locator('[data-question="open"] [data-question-own-answer]').evaluate(node => {
              const transfer = new DataTransfer()
              // Not text/plain: happy-dom's `getData('text/plain')` hands back a file of that type, where a browser skips files.
              transfer.items.add(new File(['pasted evidence'], 'pasted.md', { type: 'text/markdown' }))
              node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
            }),
          )
          yield* seeVisible(first, '[data-question="open"] button[aria-label="Remove pasted.md"]', 10_000)
          // The picture shows the files once their upload is done, not "Preparing…" or "Uploading…".
          yield* Effect.promise(() =>
            first.waitForFunction(() => !/Uploading|Preparing/u.test(document.querySelector('[data-question="open"]')?.textContent ?? ''), undefined, {
              timeout: 30_000,
            }),
          )
          yield* shoot(first, 'single-desktop-01-open.png')
          yield* Effect.promise(() => first.locator('[data-question="open"] [data-question-choice="Yes"]').click())
          yield* Effect.promise(() => first.locator('[data-question="open"] button', { hasText: 'Submit' }).click())
          yield* waitText(first, '#messages', 'answers:')
          yield* seeAttached(first, '#run-state[data-state="completed"]')
          yield* seeText(first, '#messages', '"Ship the release?":"Yes')
          if (inBrowser) yield* seeText(first, '#messages', 'ship evidence')
          yield* seeText(first, '#messages', 'pasted evidence')
          yield* shoot(first, 'single-desktop-02-answered.png')
          // The chat composer, once the question is answered: the look the own-answer box must match.
          yield* shoot(first, 'chat-composer-desktop.png')

          yield* longBatch(first, 'desktop', (yield* startTurn('ask long batch')).threadId)

          const narrowSingle = yield* open(phone, { navigationTimeout: 120_000 })
          const singlePhone = yield* startTurn('ask single')
          yield* show(narrowSingle, singlePhone.threadId)
          yield* seeVisible(narrowSingle, '[data-question="open"] [data-question-own-answer]', 45_000)
          yield* waitText(narrowSingle, '[id^="approval-waiting"]', 'Waiting for your answers')
          yield* shoot(narrowSingle, 'single-phone-01-open.png')
          yield* Effect.promise(() => narrowSingle.locator('[data-question="open"] [data-question-choice="Yes"]').click())
          yield* Effect.promise(() => narrowSingle.locator('[data-question="open"] button', { hasText: 'Submit' }).click())
          yield* waitText(narrowSingle, '#messages', 'answers:')
          yield* seeAttached(narrowSingle, '#run-state[data-state="completed"]')
          yield* shoot(narrowSingle, 'single-phone-02-answered.png')
          yield* shoot(narrowSingle, 'chat-composer-phone.png')
          yield* Effect.promise(() => narrowSingle.close())

          const narrow = yield* open(phone, { navigationTimeout: 120_000 })
          const batchPhone = yield* startTurn('ask batch')
          yield* show(narrow, batchPhone.threadId)
          yield* seeVisible(narrow, form, 45_000)
          yield* seeText(narrow, form, 'Which database?')
          yield* seeText(narrow, form, 'Which cache?')
          yield* waitText(narrow, `${form} [data-question-status]`, '0 of 3 answered')
          yield* waitText(narrow, `${form} [data-question-skip-form]`, 'Skip all')
          yield* Effect.promise(() => narrow.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(narrow, 'batch-phone-01-open.png')
          // Positions need a layout, which the in-process page has not: a real browser's run measures them.
          if (inBrowser) {
            // The run card's line sits 28 px above the card on a phone (measured 2026-12-30: line bottom 103, card top 131): a
            // larger gap is a regression in the run card's own spacing, not the card's.
            // The boxes that fill the gap, named: a red run says which element holds the room (gb2k78vt).
            const gap = yield* Effect.promise(() =>
              narrow.evaluate(() => {
                const card = document.querySelector<HTMLElement>('[data-question="open"][data-question-batch]')
                const line = document.querySelector<HTMLElement>('#approval-waiting')
                if (!card || !line) return null
                const top = line.getBoundingClientRect().bottom
                const bottom = card.getBoundingClientRect().top
                const between = [...document.querySelectorAll<HTMLElement>('body *')]
                  .filter(element => {
                    const box = element.getBoundingClientRect()
                    return box.height > 0 && box.top >= top - 1 && box.bottom <= bottom + 1 && !element.contains(card) && !element.contains(line)
                  })
                  .slice(0, 12)
                  .map(element => {
                    const box = element.getBoundingClientRect()
                    const name =
                      element.getAttribute('data-part') ??
                      element.getAttribute('data-ui-item') ??
                      element.getAttribute('data-ui-region') ??
                      element.tagName.toLowerCase()
                    return `${name} ${Math.round(box.top)}-${Math.round(box.bottom)}`
                  })
                return { gap: Math.round(bottom - top), between: between.join(' | ') }
              }),
            )
            assert.isNotNull(gap)
            assert.isAtMost(gap?.gap ?? Infinity, 32, `the gap above the batch card, filled by: ${gap?.between ?? ''}`)
            // The questions scroll inside the card; its head and its Submit row stay in view, and the whole card sits in the dock.
            const clipped = yield* Effect.promise(() =>
              narrow.evaluate(() => {
                const card = document.querySelector<HTMLElement>('[data-question="open"][data-question-batch]')
                const body = card?.querySelector<HTMLElement>('[data-question-body]')
                const submit = card?.querySelector<HTMLElement>('[data-question-submit]')
                const dock = card?.closest<HTMLElement>('[data-part="composer-dock"]')
                if (!card || !body || !submit || !dock) return null
                body.scrollTop = body.scrollHeight
                const cardRect = card.getBoundingClientRect()
                return {
                  cardBottom: Math.round(cardRect.bottom),
                  dockBottom: Math.round(dock.getBoundingClientRect().bottom),
                  submitBottom: Math.round(submit.getBoundingClientRect().bottom),
                  viewport: window.innerHeight,
                }
              }),
            )
            assert.isNotNull(clipped)
            assert.isAtMost(clipped?.cardBottom ?? Infinity, (clipped?.dockBottom ?? 0) + 1)
            assert.isAtMost(clipped?.submitBottom ?? Infinity, clipped?.cardBottom ?? 0)
            assert.isAtMost(clipped?.cardBottom ?? Infinity, clipped?.viewport ?? 0)
          }
          yield* rowTold(narrow, { size: 'phone', state: 'waiting', words: 'Waiting for you' })
          const phoneItems = narrow.locator('[data-question-item]')
          yield* Effect.promise(() => phoneItems.nth(0).locator('[data-question-choice="SQLite"]').click())
          if (inBrowser) yield* captureFiles(narrow, 'phone')
          yield* Effect.promise(() => phoneItems.nth(1).locator('[data-question-choice="Node"]').click())
          yield* Effect.promise(() => phoneItems.nth(2).locator('[data-question-choice="Memory"]').click())
          yield* Effect.promise(() => narrow.locator('[data-question-submit]').click())
          yield* waitText(narrow, '#messages', 'answers:')
          yield* seeAttached(narrow, '#run-state[data-state="completed"]')
          yield* shoot(narrow, 'batch-phone-02-answered.png')
          yield* rowTold(narrow, { size: 'phone', state: 'answered', words: 'Answered' })

          // The in-process page loads no frame and says so for each one: that is not the page's error.
          const frameNotLoaded = 'Iframe page loading is disabled'
          assert.deepStrictEqual(
            pageErrors.filter(error => !error.includes(frameNotLoaded)),
            [],
            'no page errors',
          )
          yield* longBatch(narrow, 'phone', (yield* startTurn('ask long batch')).threadId)
          assert.deepStrictEqual(misfits, [], 'each question of a real batch reads whole in the card, desktop and phone')
          yield* Effect.promise(() => narrow.close())
        }).pipe(Effect.scoped),
      liveTimeout,
    )
    it.effect(
      'the short window keeps the first question of a batch in sight, under the header, with Submit whole',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-question-card-' })
          const shims = path.join(scratch, 'bin')
          const loginHome = path.join(scratch, 'login')
          const project = path.join(scratch, 'project')
          yield* fs.makeDirectory(path.join(loginHome, '.claude'), { recursive: true })
          yield* fs.makeDirectory(project, { recursive: true })
          yield* claudeShim(shims)
          const { open, home } = yield* openLiveSession(script, {
            devArgs: ['--project', project],
            env: {
              HOME: loginHome,
              PATH: `${shims}:${process.env.PATH ?? ''}`,
              CLAUDE_CONFIG_DIR: path.join(loginHome, '.claude'),
              NOTRECODE_WEB_ENABLE: 'agent-runtimes',
              NOTRECODE_WEB_OWNER: '1',
            },
          })
          yield* works({ home, args: ['config', 'set', 'agent-loop.agents', agentTools] })
          const shots = path.resolve(import.meta.dirname, '../../../plugins/agent-loop/artifacts/question-form')
          const shoot = shootInto({ directory: shots })
          const first = yield* open(desktop)
          const server = yield* meta(first, 'notrecode-server')
          const token = yield* meta(first, 'notrecode-token')
          const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
          // Light, as the before pictures: the installation's theme mode "system" followed the host's dark scheme.
          yield* call('config.set', { key: 'web.theme', value: { mode: 'light', name: 'default' }, scope: 'installation' })
          yield* Effect.promise(() => first.reload({ timeout: 120_000 }))
          const show = (target: Page, threadId: string) =>
            Effect.promise(() => target.goto(`${target.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(threadId)}`, { timeout: 120_000 }))
          const startTurn = (text: string) =>
            Effect.gen(function* () {
              const threadId = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: text }))).id
              yield* call('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text }] })
              const run = yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId, agent: 'claude-code' }))

              return { threadId, runId: run.runId }
            })

          const batch = yield* startTurn('ask batch')
          yield* show(first, batch.threadId)
          yield* seeVisible(first, form, 45_000)
          yield* seeText(first, form, 'Which database?')
          yield* seeText(first, form, 'Which runtime?')
          yield* seeText(first, form, 'Which cache?')
          yield* waitText(first, `${form} [data-question-count]`, '3 questions')
          yield* waitText(first, `${form} [data-question-skip-form]`, 'Skip all')
          assert.strictEqual(yield* Effect.promise(() => first.locator(form).count()), 1, 'one form holds the batch')
          assert.strictEqual(
            yield* Effect.promise(() => first.locator(`${form} [data-question-answer]`).count()),
            3,
            'all three questions render their choices and own-answer field in the one card',
          )
          assert.strictEqual(
            yield* Effect.promise(() => first.getByRole('button', { name: 'Answer', exact: true }).count()),
            0,
            'the run card offers no Answer button that would open a side panel or do nothing in the thread',
          )
          yield* Effect.promise(() => first.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          // A short window (1280 × 440): the head and the Submit row used to take the card's whole height, so the questions
          // got 0 px and the form drew its count and Skip all with no question (the owner's screenshot, 2026-12-31, ask
          // hzxabq1v). The first question must stay in sight; the picture is taken before the check so a red run keeps it.
          yield* Effect.promise(() => first.setViewportSize({ width: 1280, height: 440 }))
          yield* Effect.promise(() => first.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(first, 'batch-desktop-short-01-open.png')
          const shortFirstShown = yield* Effect.promise(() =>
            first
              .locator('[data-question-item]')
              .nth(0)
              .evaluate(element => {
                let scroller = element.parentElement
                while (scroller !== null && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement
                if (scroller === null) return true
                const shown = scroller.getBoundingClientRect()
                const own = element.getBoundingClientRect()
                return scroller.clientHeight > 0 && own.top < shown.bottom && own.bottom > shown.top
              }),
          )
          // The composer stays on screen under the form: a floor on the card or the dock must not push it out of the window
          // (the owner's review, 2026-12-31: the send button and the Ask row were cut off).
          // Its bottom must sit above the status bar (`shell.statusbar`), which covers the window's foot.
          const shortComposer = yield* Effect.promise(() =>
            first.evaluate(() => {
              // The visible composer (a hidden panel's copy has no box), its box and the bar's top, for the message.
              const composers = [...document.querySelectorAll<HTMLElement>('[data-part="composer"]')]
              const composer = composers.find(element => element.getBoundingClientRect().height > 0)
              // The bottom bar is the one that sits in the window's lower half (a region of the same name is also drawn at the top).
              const bar = [...document.querySelectorAll<HTMLElement>('[data-ui-region="shell.statusbar"]')].find(
                element => element.getBoundingClientRect().top > window.innerHeight / 2,
              )
              const floor = bar === undefined ? window.innerHeight : bar.getBoundingClientRect().top
              if (composer === undefined) return { shown: false, box: 'no visible composer', floor }
              const own = composer.getBoundingClientRect()
              return {
                shown: own.top >= 0 && own.bottom <= floor,
                box: `${Math.round(own.top)}-${Math.round(own.bottom)}`,
                floor: Math.round(floor),
              }
            }),
          )
          const shortComposerShown = shortComposer.shown
          // The first question's choices are drawn inside the card and inside the window: a card that shows its head, its count
          // and Skip all but no choice fails here (the owner's review, 2026-12-31, on the 1280 × 440 picture).
          const shortChoice = yield* Effect.promise(() =>
            first
              .locator('[data-question-item]')
              .nth(0)
              .evaluate(item => {
                // The part of an element that is drawn: its box cut by every ancestor that clips (any overflow but visible), and the window.
                const visibleBox = (element: HTMLElement) => {
                  const own = element.getBoundingClientRect()
                  let top = Math.max(0, own.top)
                  let bottom = Math.min(window.innerHeight, own.bottom)
                  for (let ancestor = element.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
                    const style = getComputedStyle(ancestor)
                    if (style.overflowY === 'visible' && style.overflowX === 'visible') continue
                    const box = ancestor.getBoundingClientRect()
                    top = Math.max(top, box.top)
                    bottom = Math.min(bottom, box.bottom)
                  }
                  return { height: Math.max(0, bottom - top), box: `${Math.round(own.top)}-${Math.round(own.bottom)}` }
                }
                const choice = item.querySelector<HTMLElement>('[data-question-choice]')
                if (choice === null) return { shown: false, box: 'no choice drawn' }
                const seen = visibleBox(choice)
                return { shown: seen.height >= 20, box: `${seen.box}, ${Math.round(seen.height)} px seen` }
              }),
          )
          // The card starts below the thread header at 1280 × 440 too (box, not text): the owner's picture had its head in the header row.
          const shortHeader = yield* Effect.promise(() =>
            first.evaluate(() => {
              const card = document.querySelector<HTMLElement>('[data-question="open"][data-question-batch]')
              const header = document.querySelector<HTMLElement>('[data-part="thread-header"]')
              if (card === null || header === null) return { under: false, box: 'no card or thread header drawn' }
              const top = card.getBoundingClientRect().top
              const bottom = header.getBoundingClientRect().bottom
              return { under: top < bottom - 1, box: `card top ${Math.round(top)}, header bottom ${Math.round(bottom)}` }
            }),
          )
          const narrow = yield* open(phone, { navigationTimeout: 120_000 })
          const batchPhone = yield* startTurn('ask batch')
          yield* show(narrow, batchPhone.threadId)
          yield* seeVisible(narrow, form, 45_000)
          yield* seeText(narrow, form, 'Which database?')
          yield* seeText(narrow, form, 'Which cache?')
          yield* waitText(narrow, `${form} [data-question-count]`, '3 questions')
          yield* waitText(narrow, `${form} [data-question-skip-form]`, 'Skip all')
          yield* Effect.promise(() => narrow.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          // A short phone (390 × 440), where the status fold's rows above the form take the room (ask hzxabq1v): the picture
          // is kept whatever the check says, so a red run still shows the state.
          yield* Effect.promise(() => narrow.setViewportSize({ width: 390, height: 440 }))
          yield* Effect.promise(() => narrow.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(narrow, 'batch-phone-short-01-open.png')
          // On the short phone the card stays below the thread header and clear of the run line, and its Submit and the
          // composer's buttons are whole on the screen: the review (2026-12-31) saw the card over the header, Submit and the
          // composer cut at the foot. The list of what breaks names each one.
          const phoneShort = yield* Effect.promise(() =>
            narrow.evaluate(() => {
              const problems: string[] = []
              // The part of an element that is drawn: its box cut by every ancestor that clips, and the window's edges.
              const drawn = (element: HTMLElement) => {
                const own = element.getBoundingClientRect()
                let top = Math.max(0, own.top)
                let bottom = Math.min(window.innerHeight, own.bottom)
                for (let ancestor = element.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
                  const style = getComputedStyle(ancestor)
                  if (style.overflowY === 'visible' && style.overflowX === 'visible') continue
                  const box = ancestor.getBoundingClientRect()
                  top = Math.max(top, box.top)
                  bottom = Math.min(bottom, box.bottom)
                }
                return {
                  whole: own.height > 0 && Math.abs(top - own.top) < 1 && Math.abs(bottom - own.bottom) < 1,
                  box: `${Math.round(own.top)}-${Math.round(own.bottom)}`,
                }
              }
              const card = document.querySelector<HTMLElement>('[data-question="open"][data-question-batch]')
              if (card === null) return { problems: ['no batch card'] }
              const cardBox = card.getBoundingClientRect()
              const overlaps = (a: DOMRect, b: DOMRect) => a.top < b.bottom && a.bottom > b.top && a.left < b.right && a.right > b.left
              const header = document.querySelector<HTMLElement>('[data-breadcrumb-title]')
              const lead = document.querySelector<HTMLElement>('[data-part="header-lead"]')
              const line = document.querySelector<HTMLElement>('[id^="approval-waiting"]')
              if (header && overlaps(cardBox, header.getBoundingClientRect()))
                problems.push(
                  `the batch card runs over the thread title (card top ${Math.round(cardBox.top)}, title ${Math.round(header.getBoundingClientRect().top)}-${Math.round(header.getBoundingClientRect().bottom)})`,
                )
              if (lead && overlaps(cardBox, lead.getBoundingClientRect())) problems.push('the batch card runs over the thread header row')
              if (line && overlaps(cardBox, line.getBoundingClientRect())) problems.push('the batch card runs over the run line')
              // Every visible text node in the whole window, each one's drawn rects (a Range on its text, clipped by every scroller
              // and the window's edges). The header's title and the card's header are two layers: a scoped check cannot see one
              // over the other. Two texts crossing by more than 1 px fail, unless one element holds the other.
              const texts: { label: string; element: Element; rect: { left: number; right: number; top: number; bottom: number } }[] = []
              const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
              for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                const label = (node.textContent ?? '').trim()
                const parent = node.parentElement
                if (label === '' || parent === null || parent.closest('[hidden], [aria-hidden="true"]') !== null) continue
                const range = document.createRange()
                range.selectNodeContents(node)
                for (const rect of range.getClientRects()) {
                  if (rect.width === 0 || rect.height === 0) continue
                  let { left, right, top, bottom } = {
                    left: Math.max(0, rect.left),
                    right: Math.min(window.innerWidth, rect.right),
                    top: Math.max(0, rect.top),
                    bottom: Math.min(window.innerHeight, rect.bottom),
                  }
                  for (let ancestor: Element | null = parent; ancestor !== null; ancestor = ancestor.parentElement) {
                    const style = getComputedStyle(ancestor)
                    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
                    const box = ancestor.getBoundingClientRect()
                    left = Math.max(left, box.left)
                    right = Math.min(right, box.right)
                    top = Math.max(top, box.top)
                    bottom = Math.min(bottom, box.bottom)
                  }
                  if (right - left > 0 && bottom - top > 0) texts.push({ label: label.slice(0, 32), element: parent, rect: { left, right, top, bottom } })
                }
              }
              for (let i = 0; i < texts.length; i++) {
                for (let j = i + 1; j < texts.length; j++) {
                  const a = texts[i]
                  const b = texts[j]
                  if (!a || !b) continue
                  if (a.element.contains(b.element) || b.element.contains(a.element)) continue
                  const dx = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left)
                  const dy = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top)
                  if (dx > 1 && dy > 1) problems.push(`"${a.label}" is drawn over "${b.label}" (${Math.round(dx)} × ${Math.round(dy)} px)`)
                }
              }
              for (const element of card.querySelectorAll<HTMLElement>('[data-question-skip-form] button, [data-question-submit]')) {
                const part = drawn(element)
                if (!part.whole) problems.push(`${element.textContent?.trim() || 'button'} is not whole on the screen: ${part.box}`)
              }
              for (const button of document.querySelectorAll<HTMLElement>('[data-part="composer"] button')) {
                if (button.getBoundingClientRect().height === 0) continue
                const part = drawn(button)
                if (!part.whole)
                  problems.push(`composer button ${button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''} is not whole: ${part.box}`)
              }
              // The first question's choices are drawn in sight: at least 20 px of one is on the screen (the owner's 390 px picture
              // showed 0 px between "Which database?" and "0 of 3 answered").
              const choice = card.querySelector<HTMLElement>('[data-question-choice]')
              if (choice === null) problems.push('no choice of the first question is drawn')
              else {
                let top = Math.max(0, choice.getBoundingClientRect().top)
                let bottom = Math.min(window.innerHeight, choice.getBoundingClientRect().bottom)
                for (let ancestor = choice.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
                  const style = getComputedStyle(ancestor)
                  if (style.overflowY === 'visible' && style.overflowX === 'visible') continue
                  const box = ancestor.getBoundingClientRect()
                  top = Math.max(top, box.top)
                  bottom = Math.min(bottom, box.bottom)
                }
                if (bottom - top < 20) problems.push(`the first question's choices are not drawn in sight (${Math.round(bottom - top)} px seen)`)
              }
              // The card starts below the thread header, as boxes: its top edge at or under the header's bottom edge.
              const threadHeader = document.querySelector<HTMLElement>('[data-part="thread-header"]')
              if (threadHeader !== null && cardBox.top < threadHeader.getBoundingClientRect().bottom - 1)
                problems.push(
                  `the card starts under the thread header (card top ${Math.round(cardBox.top)}, header bottom ${Math.round(threadHeader.getBoundingClientRect().bottom)})`,
                )
              return { problems }
            }),
          )
          yield* Effect.promise(() => narrow.setViewportSize({ width: 390, height: 844 }))
          // The short-window checks (1280 × 440) come before the phone's gap, so one red check does not hide the other.
          // Every short-window problem in one list, so one run names them all (the baseline shows each red at once).
          const shortProblems = [
            ...(shortFirstShown ? [] : ['1280 × 440: the first question of the batch is not in sight, 0 px under its head']),
            ...(shortChoice.shown ? [] : [`1280 × 440: the first question's choices are not drawn in sight (${shortChoice.box})`]),
            ...(shortHeader.under ? [`1280 × 440: the card starts under the thread header (${shortHeader.box})`] : []),
            ...(shortComposerShown
              ? []
              : [
                  `1280 × 440: the composer, its send button and its Ask row are not on screen under the batch (composer ${shortComposer.box}, bar top ${String(shortComposer.floor)})`,
                ]),
            ...phoneShort.problems.map(problem => `390 × 440: ${problem}`),
          ]
          assert.deepStrictEqual(
            shortProblems,
            [],
            'the batch card on a short window: nothing cut, nothing under the header, the first question and its choices in sight',
          )
        }).pipe(Effect.scoped),
      liveTimeout,
    )

    it.effect(
      'the status fold lists every question that waits in any thread, and counts only the ones that still wait',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-question-fold-' })
          const shims = path.join(scratch, 'bin')
          const loginHome = path.join(scratch, 'login')
          const project = path.join(scratch, 'project')
          yield* fs.makeDirectory(path.join(loginHome, '.claude'), { recursive: true })
          yield* fs.makeDirectory(project, { recursive: true })
          yield* claudeShim(shims)
          // Six threads, each with one question still waiting (the owner's fold, 2026-12-31: six questions across threads).
          // `ask single` makes the fake CLI ask one question, as the batch and single turns above do.
          const topics = [1, 2, 3, 4, 5, 6] as const
          const { open, pageErrors, home } = yield* openLiveSession(script, {
            devArgs: ['--project', project],
            env: {
              HOME: loginHome,
              PATH: `${shims}:${process.env.PATH ?? ''}`,
              CLAUDE_CONFIG_DIR: path.join(loginHome, '.claude'),
              NOTRECODE_WEB_ENABLE: 'agent-runtimes',
              NOTRECODE_WEB_OWNER: '1',
            },
          })
          yield* works({ home, args: ['config', 'set', 'agent-loop.agents', agentTools] })
          const first = yield* open(desktop)
          const server = yield* meta(first, 'notrecode-server')
          const token = yield* meta(first, 'notrecode-token')
          const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })
          yield* call('config.set', { key: 'web.theme', value: { mode: 'light', name: 'default' }, scope: 'installation' })
          yield* Effect.promise(() => first.reload({ timeout: 120_000 }))

          const threads: Array<string> = []
          for (const topic of topics) {
            const created = yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: `fold ${topic}` }))
            yield* call('messages.send', { thread: created.id, parts: [{ _tag: 'Text', text: `ask single fold ${topic}` }] })
            yield* call('agent.run', { threadId: created.id, agent: 'claude-code' })
            threads.push(created.id)
          }
          // The Automations row: one timer that wakes the first thread (the status fold lists it).
          yield* call('triggers.create', {
            name: 'Fold check',
            source: { type: 'timer', config: { every: '1h' } },
            action: { _tag: 'Wake', threadId: threads[0] ?? '', message: 'Fold check' },
          })

          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '../../../plugins/agent-loop/artifacts/question-fold') })
          const fold = (page: Page) => page.locator('[data-part="thread-status"]').first()
          /** Opens the thread, then the Status fold from its one line (the bottom status bar's fold, as the owner opened it). */
          const openFold = (target: Page, threadId: string) =>
            Effect.gen(function* () {
              yield* Effect.promise(() => target.goto(`${target.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(threadId)}`, { timeout: 120_000 }))
              yield* Effect.promise(() => target.locator('[data-part="thread-line"]').first().click({ timeout: 45_000 }))
              yield* seeVisible(target, '[data-part="thread-status"]', 30_000)
            })

          const firstThread = threads[0] ?? ''
          yield* openFold(first, firstThread)
          yield* Effect.promise(() => first.waitForLoadState('networkidle', { timeout: 30_000 }))
          // The fold fills once the other threads' questions arrive, after the network is quiet: wait for what it names, the
          // same words the assertion below reads, rather than for the network alone.
          yield* Effect.promise(() =>
            first.waitForFunction(
              () =>
                /\b6 (questions|to answer)|\b1 question\b[\s\S]*\b5 in 5 other threads/u.test(
                  document.querySelector('[data-part="thread-status"]')?.textContent ?? '',
                ),
              undefined,
              { timeout: 30_000 },
            ),
          )
          const desktopFold = yield* Effect.promise(() => fold(first).innerText())
          yield* shoot(first, 'fold-desktop-01-open.png')
          const desktopSubmit = yield* Effect.promise(() => first.locator('[data-part="thread-status"] [data-question-submit]').count())
          const desktopItems = yield* Effect.promise(() => first.locator('[data-part="thread-status"] [data-question-item]').count())
          const desktopChoices = yield* Effect.promise(() => first.locator('[data-part="thread-status"] [data-question-choice]').count())

          // Two of the six answered from the CLI: the count drops to four, and the answered ones are not counted or listed.
          const waiting = Schema.decodeUnknownSync(Asked)(JSON.parse(yield* works({ home, args: ['questions', 'list', '--status', 'open', '--json'] })))
          assert.strictEqual(waiting.length, 6, `six questions wait before any answer: ${waiting.map(question => question.question).join(', ')}`)
          for (const question of waiting.slice(0, 2)) yield* works({ home, args: ['questions', 'answer', question.id, '--selected', 'Yes'] })
          yield* Effect.promise(() =>
            // Both answers are in when the band says three others: waiting only for "not six" would stop after the first answer.
            first.waitForFunction(() => /\b3 in 3 other threads/u.test(document.body.innerText), undefined, { timeout: 30_000 }),
          )
          const afterAnswers = yield* Effect.promise(() => first.locator('[data-part="thread-status"]').first().innerText())
          // Ground truth from the operation the band reads: the count of other threads with open questions, server side.
          const counted = Schema.decodeUnknownSync(Schema.Struct({ elsewhere: Schema.Struct({ total: Schema.Number, threads: Schema.Number }) }))(
            JSON.parse(yield* call('questions.waiting', { threadId: firstThread })),
          )
          const openOthers = Schema.decodeUnknownSync(Asked)(
            JSON.parse(yield* works({ home, args: ['questions', 'list', '--status', 'open', '--json'] })),
          ).length
          assert.deepStrictEqual(
            { total: counted.elsewhere.total, threads: counted.elsewhere.threads },
            { total: 3, threads: 3 },
            `questions.waiting counts the other threads still open (open questions now: ${openOthers}, fold text: ${afterAnswers.replace(/\s+/gu, ' ')})`,
          )
          yield* shoot(first, 'fold-desktop-02-after-two-answered.png')
          assert.isFalse(/\b6 (questions|to answer)/u.test(afterAnswers), `answered questions are no longer counted: ${afterAnswers}`)
          // The four still waiting: one in this thread and three in three others (the band reads them as "1 question" and "3 in 3 other threads").
          assert.match(afterAnswers, /\b3 in 3 other threads/u, `the three in other threads that still wait are counted: ${afterAnswers}`)

          const narrow = yield* open(phone, { navigationTimeout: 120_000 })
          yield* openFold(narrow, firstThread)
          yield* Effect.promise(() => narrow.waitForLoadState('networkidle', { timeout: 30_000 }))
          const phoneFold = yield* Effect.promise(() => fold(narrow).innerText())
          yield* shoot(narrow, 'fold-phone-01-open.png')

          // The owner's rule: a Submit never sits over nothing to answer, and the count names questions a person can open.
          const report = { desktopSubmit, desktopItems, desktopChoices, desktopFold, phoneFold }
          assert.isFalse(
            desktopSubmit > 0 && desktopItems === 0,
            `a Submit with no question under it (items ${desktopItems}, choices ${desktopChoices}): ${JSON.stringify(report)}`,
          )
          assert.isFalse(desktopFold.includes('0 of'), `the fold never says "0 of N answered" beside nothing to answer: ${desktopFold}`)
          assert.match(
            desktopFold,
            /\b6 (questions|to answer)|\b1 question\b[\s\S]*\b5 in 5 other threads/u,
            `the fold names the questions that wait: ${desktopFold}`,
          )
          assert.deepStrictEqual(
            pageErrors.filter(error => !error.includes('Iframe page loading is disabled')),
            [],
            'no page errors',
          )
          yield* Effect.promise(() => narrow.close())
        }).pipe(Effect.scoped),
      liveTimeout * 2,
    )
  })
})
