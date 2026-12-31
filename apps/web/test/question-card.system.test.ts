import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { builtCli, fill, platform, press, seeAttached, seeCount, seeText, seeVisible, shootInto, type Viewport } from '@notrecode/web-testing'
import { inBrowser, liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * A pending `questions.ask` card survives leaving its thread and coming back: the remount reads the question the parked
 * call asked (`questions.get` by tool call), the person answers once, the parked run resumes and the card then shows the
 * answer instead of the choices — and a second answer refuses, because the question is no longer pending. That round
 * trip is the whole point: a remount must not take the same decision twice, and it must not lose the decision either.
 *
 * The second attempt is the CLI's, on the same installation. An agent principal never gets there (`questions.answer`
 * refuses one before reading the question), and an answered card draws no Answer button, so the stored row is what
 * proves the refusal.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const prompt = 'Ask me before you ship'
const asked = 'Ship the release?'
/** The call's own card in the messages: that it waits, then what was answered. */
const card = '#messages [data-question]'
/** The form that answers it, on the message box. */
const form = '[data-part="composer-dock"] [data-question="open"]'
const script = JSON.stringify([
  {
    match: 'Ask me',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question: asked,
              options: [
                { label: 'Yes', preview: '<p id="v">Ship it</p>' },
                { label: 'No', preview: '<p>Wait for the review</p>' },
              ],
              allowCustom: true,
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask me', text: ['Noted the answer.'] },
])

/**
 * The dev app's one agent may call the demo tool and the goal tools; the ask-the-user tool is not among them, so a
 * scripted turn cannot ask a question until this session's agent gains it. `agent-loop.agents` is the product's own
 * setting for that, and the running app re-reads the config as its next generation — no dev-only switch is needed.
 */
const agentTools = '[{"id":"default","tools":["questions.ask"]}]'

/** One `notre` command on the session's home: the same installation the browser drives. */
const notre = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const cli = yield* builtCli
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cli, ...options.args], {
            cwd: options.home,
            env: { HOME: options.home, NOTRECODE_HOME: options.home },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )

        return { code: Number(code), stdout, stderr }
      }),
    )
  })

/** A command that must work: anything else is the environment, not the behavior under test. */
const works = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.flatMap(notre(options), result =>
    result.code === 0
      ? Effect.succeed(result.stdout)
      : Effect.die(new Error(`notre ${options.args.join(' ')} exited ${result.code}: ${result.stdout}${result.stderr}`)),
  )

/**
 * A thread the sidebar lists, picked as a person does. `notre threads new` sends nothing, so its row is in the folded
 * "Empty drafts" group from the first draw (dogfood 2026-12-04, row 20): opening the group shows it, one press.
 */
const rowOf = (page: Page, text: string) =>
  Effect.promise(async () => {
    const row = page.locator('#threads [data-thread]', { hasText: text }).first()
    if ((await row.count()) === 0) await page.locator('[data-extra-group="drafts"] button[aria-expanded="false"]').click()
    // The row's own button: a click on the row lands on it wherever the row has a layout.
    await row.locator('button').first().click()
  })

/**
 * A thread nothing was sent in: once its facts arrive the list folds it into Empty drafts (83fa94940), so whether a bare
 * row click finds it depends on that race. Wait for the group and unfold it first.
 */
const draftOf = (page: Page, text: string) =>
  Effect.promise(async () => {
    const drafts = page.locator('#threads [data-extra-group="drafts"]')
    await drafts.waitFor({ state: 'attached', timeout: 30_000 })
    const folded = drafts.locator('button[aria-expanded="false"]')
    if ((await folded.count()) > 0) await folded.click()
  }).pipe(Effect.andThen(rowOf(page, text)))

const Asked = Schema.Array(Schema.Struct({ id: Schema.String, question: Schema.String, status: Schema.String }))

/** Executable `claude` on `PATH`, answering from the agent-runtimes fixture: never a real provider CLI. */
const claudeShim = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const fixture = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'agent-runtimes', 'test', 'fixtures', 'fake-cli.mjs')
    const file = path.join(directory, 'claude')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' "$@"\n`)
    yield* fs.chmod(file, 0o755)
  })

const meta = (page: Page, name: string) =>
  Effect.map(
    Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content')),
    value => value ?? '',
  )

/** One operation over the process's own transport, answered as text; a non-200 is the test's own failure. */
const invoke = (options: { readonly server: string; readonly token: string; readonly operation: string; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))

    return body
  })

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Started = Schema.fromJsonString(Schema.Struct({ runId: Schema.String, state: Schema.String }))

/** Waits up to a minute for a text a CLI turn posts once its answers come back. */
const waitText = (page: Page, selector: string, text: string) =>
  Effect.promise(() => page.locator(selector, { hasText: text }).waitFor({ state: 'visible', timeout: 60_000 }))

describe('web: the question card after leaving the thread and coming back', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the remount reloads the pending question, answers it once, resumes the run, and a second answer is refused',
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
          yield* works({ home, args: ['threads', 'new', 'Other thread'] })
          const page = yield* open(desktop)

          yield* fill(page, '#message-draft', prompt)
          yield* press(page, '#message-draft', 'Enter')
          // Bounded: a card that never appears must name its selector, not spend the test's whole budget.
          yield* seeVisible(page, form, 30_000)
          yield* seeText(page, form, asked)
          // Each choice's own preview draws in a sandboxed, no-network frame.
          const previews = page.locator(`${form} [aria-label="Choices"] iframe`)
          assert.strictEqual(yield* Effect.promise(() => previews.count()), 2, 'one preview per option')
          for (let index = 0; index < 2; index += 1)
            assert.strictEqual(yield* Effect.promise(() => previews.nth(index).getAttribute('sandbox')), 'allow-scripts')
          const asking = page.url()

          // Another thread, then back: the timeline unmounts, and the card is mounted again on the parked call.
          yield* draftOf(page, 'Other thread')
          yield* Effect.promise(() => page.locator(card).first().waitFor({ state: 'detached', timeout: 0 }))
          // The address bar follows the panel's thread once it drew: wait for it rather than reading it mid-switch.
          yield* Effect.promise(() => page.waitForURL(url => url.toString() !== asking, { timeout: 10_000 }))
          assert.notStrictEqual(page.url(), asking, 'the sidebar row moved the panel to the other thread')
          yield* rowOf(page, prompt)
          yield* seeVisible(page, form, 30_000)
          yield* seeText(page, form, asked)

          // The one answer, from the card the remount drew: a choice, then Submit, sends it (the form above the box, as a batch of one).
          yield* Effect.promise(() => page.locator('[data-question-choice="Yes"]').click())
          yield* Effect.promise(() => page.locator(form).locator('button', { hasText: 'Submit' }).click())
          yield* seeAttached(page, `${card}[data-question="answered"]`)
          yield* seeText(page, card, 'Answered: Yes')
          yield* seeText(page, '#messages', 'Noted the answer.')
          yield* seeCount(page, '#messages [data-part="tool"]', 0)
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          assert.strictEqual(
            yield* Effect.promise(() => page.getByRole('button', { name: 'Answer', exact: true }).count()),
            0,
            'an answered card draws no Answer button',
          )

          // The row that answer settled: the second attempt has nothing left to take.
          const listed = Schema.decodeUnknownSync(Asked)(JSON.parse(yield* works({ home, args: ['questions', 'list', '--status', 'all', '--json'] })))
          assert.deepStrictEqual(
            listed.map(question => [question.question, question.status]),
            [[asked, 'answered']],
            'one question, answered',
          )
          const [question] = listed
          if (question === undefined) return yield* Effect.die(new Error('questions list named no question'))

          const second = yield* notre({ home, args: ['questions', 'answer', question.id, '--selected', '["No"]'] })
          assert.notStrictEqual(second.code, 0, `a second answer is refused: ${second.stdout}${second.stderr}`)
          assert.include(`${second.stdout}${second.stderr}`, 'already answered', 'the refusal names the answered question')
          yield* seeText(page, card, 'Answered: Yes')
          yield* Effect.promise(() => page.close())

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
          assert.strictEqual(
            yield* Effect.promise(() => first.locator('[id^="approval-title"], [id="approval"]').count()),
            0,
            'the run card draws no second card for the batch: the form card is the one card',
          )
          yield* rowTold(first, { size: 'desktop', state: 'waiting', words: 'Waiting for you' })
          yield* Effect.promise(() => first.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(first, 'batch-desktop-01-open.png')
          // A short window (1280 × 440): the head and the Submit row used to take the card's whole height, so the questions
          // got 0 px and the form drew its count and Skip all with no question (the owner's screenshot, 2026-12-31, ask
          // hzxabq1v). The first question must stay in sight; the picture is taken before the check so a red run keeps it.
          yield* Effect.promise(() => first.setViewportSize({ width: 1280, height: 440 }))
          yield* Effect.promise(() => first.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(first, 'batch-desktop-short-01-open.png')
          const shortFirstShown = yield* Effect.promise(() =>
            first.locator('[data-question-item]').nth(0).evaluate(element => {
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
          yield* waitText(narrow, `${form} [data-question-count]`, '3 questions')
          yield* waitText(narrow, `${form} [data-question-skip-form]`, 'Skip all')
          yield* Effect.promise(() => narrow.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(narrow, 'batch-phone-01-open.png')
          // A short phone (390 × 440), where the status fold's rows above the form take the room (ask hzxabq1v): the picture
          // is kept whatever the check says, so a red run still shows the state.
          yield* Effect.promise(() => narrow.setViewportSize({ width: 390, height: 440 }))
          yield* Effect.promise(() => narrow.locator(form).evaluate(element => element.scrollIntoView({ block: 'start' })))
          yield* shoot(narrow, 'batch-phone-short-01-open.png')
          yield* Effect.promise(() => narrow.setViewportSize({ width: 390, height: 844 }))
          // The short-window checks (1280 × 440) come before the phone's gap, so one red check does not hide the other.
          assert.isTrue(shortFirstShown, 'on a 1280 × 440 window the first question of the batch stays in sight, not 0 px under its head')
          assert.isTrue(shortComposerShown, `on a 1280 × 440 window the composer, its send button and its Ask row stay on screen under the batch (composer ${shortComposer.box}, bar top ${String(shortComposer.floor)})`)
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
                    const name = element.getAttribute('data-part') ?? element.getAttribute('data-ui-item') ?? element.getAttribute('data-ui-region') ?? element.tagName.toLowerCase()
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
          yield* Effect.promise(() => narrow.close())
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
