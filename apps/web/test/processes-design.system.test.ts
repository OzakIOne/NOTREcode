import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { invokeOperation, jj } from '@notrecode/kernel-test/child'
import { fill, openSession, platform, pressKey, type Viewport } from '@notrecode/web-testing'

/**
 * The Processes panel as a calm instrument (`plans/work/ui-parity.md` §4.3): a skeleton until `processes.list` answers,
 * one honest empty line with the Start action under it, a row that leads with its name and one status mark, and the pid,
 * command, directory, log path and restart policy behind one Details. Populated at 360 px, where a long command and the
 * supervisor's own log path have nowhere to overflow to. Logs is the recovery a failed process needs, and it only reads
 * the process it names. Screenshots under `apps/web/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** No turn runs in this session: the pane and its two real processes are the whole subject. */
const script = JSON.stringify([])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** A command with no space to break at, beside the long absolute log path the supervisor writes. */
const longCommand = 'echo ready; sleep 60; # /very/long/checkout/name-with-a-command-that-never-breaks-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/config.ts'

const see = (page: Page, selector: string, timeout = 15_000) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout }))

const seeText = (page: Page, selector: string, text: string, timeout = 15_000) =>
  Effect.promise(() => page.locator(selector, { hasText: text }).first().waitFor({ state: 'attached', timeout }))

/**
 * Runs the palette row `query` names. A plugin's row arrives with its contributions, after the page's first paint, so
 * the palette is opened again until the row is there: each attempt waits for that row, never for a clock.
 */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    const row = page.locator('#palette-list [role="option"]', { hasText: query }).first()
    for (let attempt = 0; attempt < 12; attempt++) {
      yield* pressKey(page, `${modKey}+k`)
      yield* see(page, '#palette-input')
      yield* fill(page, '#palette-input', query)
      if (
        yield* Effect.promise(() =>
          row.waitFor({ timeout: 1_500 }).then(
            () => true,
            () => false,
          ),
        )
      ) {
        yield* Effect.promise(() => row.click())
        return
      }
      yield* pressKey(page, 'Escape')
    }
    throw new Error(`the palette never offered a row for ${query}`)
  })

/** A real JJ repository: `processes.start` runs in the calling thread's workspace, so the thread needs one. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-processes-design-' })
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'notes.txt'), 'hello world\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })

  return project
})

const Processes = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    status: Schema.String,
    pid: Schema.NullOr(Schema.Int),
    exitCode: Schema.NullOr(Schema.Int),
    restarts: Schema.Int,
  }),
)

type Recorded = (typeof Processes.Type)[number]

/** What the door reads: the operation registry's own list, so a wait is on a signal and never on a clock. */
const doorReads = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    const body = yield* invokeOperation({ server, token, operation: 'processes.list', input: {} })
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Processes))(body)
  })

/** The state a process is in, apart from when it was last written: what a read must never move. */
const state = (rows: ReadonlyArray<Recorded>, name: string) => {
  const row = rows.find(candidate => candidate.name === name)
  assert.isDefined(row, `${name} is recorded`)
  return { status: row.status, pid: row.pid, exitCode: row.exitCode, restarts: row.restarts }
}

/**
 * Waits until the supervisor recorded `name` as exited: each pass is one round trip to `processes.list`, and a running
 * process answers `running` until its own exit lands. Bounded, so a process that never exits fails the test.
 */
const seeFinished = (page: Page, name: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      const row = (yield* doorReads(page)).find(candidate => candidate.name === name)
      if (row !== undefined && (row.status === 'failed' || row.status === 'exited')) return row.status
    }
    throw new Error(`${name} is still running after 100 reads of processes.list`)
  })

/** What the pane does with the row, measured: the page, the row, the open Details and every value it holds. */
const measureRow = (page: Page, name: string) =>
  Effect.promise(() =>
    page.evaluate(processName => {
      const row = document.querySelector(`[data-process="${processName}"]`)
      if (row === null) throw new Error(`no row for ${processName}`)
      const details = row.querySelector('[data-process-details]')
      if (details === null) throw new Error(`no Details for ${processName}`)
      const detailsText = details.textContent ?? ''
      // What the row says outside its Details: the folded text is a child of the row, so take it out first.
      const outsideText = (row.textContent ?? '').split(detailsText).join('')
      const values = [...row.querySelectorAll('[data-process-detail] dd')]
      const status = row.querySelector('[data-status]')
      const command = row.querySelector('[data-tip-when="cut"]')
      return {
        page: document.documentElement.scrollWidth - window.innerWidth,
        row: row.scrollWidth - row.clientWidth,
        details: details.scrollWidth - details.clientWidth,
        values: values.map(value => value.scrollWidth - value.clientWidth),
        status: status === null ? '' : (status.textContent ?? '').trim(),
        statuses: row.querySelectorAll('[data-status]').length,
        // The command and the log path are in full in Details; the row keeps the command as one muted, cut line only.
        folded: detailsText.includes('never-breaks') && detailsText.includes('/processes/logs/'),
        outside: outsideText.includes('/processes/logs/'),
        commandLine: command === null ? '' : getComputedStyle(command).whiteSpace,
      }
    }, name),
  )

describe('web: processes panel design', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a quiet list leads with name and one status, folds the rest into Details, never overflows a 360 px pane, and Logs recovers a failed process without touching it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          const project = yield* makeProject
          // The empty state belongs to the fresh installation: the second pass runs against the first one's records.
          let first = true
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `w18-${viewport.name}${name === '' ? '' : `-${name}`}.png`)
            const failed = `dev-fail-${viewport.name}`
            const running = `dev-long-${viewport.name}`
            const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
            const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
            assert.isNotNull(server, 'the page carries its transport URL')
            assert.isNotNull(token, 'the page carries its token')
            const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })

            // On the fresh installation the first read answers with nothing recorded yet: one honest line and the Start
            // action under it, and no placeholder left behind.
            yield* openFromPalette(page, 'Open Processes')
            yield* see(page, '#processes-panel')
            if (first) {
              yield* seeText(page, '#processes-empty', 'No process started from here yet')
              assert.strictEqual(yield* Effect.promise(() => page.locator('[data-processes-loading]').count()), 0, 'the skeleton is gone once the list is read')
            }
            assert.isTrue(yield* Effect.promise(() => page.locator('[data-action="start"]').isDisabled()), 'Start waits for a name and a command')
            yield* fill(page, '#process-name', `typed-${viewport.name}`)
            yield* fill(page, '#process-command', 'echo typed')
            assert.isFalse(yield* Effect.promise(() => page.locator('[data-action="start"]').isDisabled()), 'both fields make Start available')
            yield* fill(page, '#process-command', '')
            assert.isTrue(yield* Effect.promise(() => page.locator('[data-action="start"]').isDisabled()), 'emptying the command holds it again')
            yield* fill(page, '#process-command', 'echo typed')
            // The press reaches the island: the panel answers with the process it started, or with why it could not. This
            // dev profile registers no thread-scoped workspace root, so here the answer is the reason, not a process.
            yield* Effect.promise(() => page.locator('[data-action="start"]').click())
            yield* Effect.promise(() => page.locator('#processes-notice, #processes-error[role="alert"]').first().waitFor({ timeout: 20_000 }))
            yield* shoot('')

            // Two real processes under this installation's supervisor, started through the operation the pane's own Start
            // calls, with the project as the working directory a panel cannot name.
            yield* call('processes.start', { name: failed, command: 'echo boom-from-log; exit 7', cwd: project })
            yield* seeFinished(page, failed)
            yield* call('processes.start', { name: running, command: longCommand, cwd: project })
            first = false
            // The page reloads into the same dock, and the panel reads the list again as a page opens it.
            yield* Effect.promise(() => page.reload())
            yield* Effect.promise(() => page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 20_000 }))
            const restored = yield* Effect.promise(() => page.locator('#processes-panel').count())
            if (restored === 0) yield* openFromPalette(page, 'Open Processes')
            yield* see(page, `[data-process="${failed}"]`)
            yield* seeText(page, `[data-process="${failed}"]`, 'failed')
            yield* seeText(page, `[data-process="${running}"]`, 'running')

            // One status per row; the command is one muted cut line, and it and the log path are in full behind Details.
            const head = yield* measureRow(page, running)
            assert.strictEqual(head.statuses, 1, 'a row has one status seat')
            assert.strictEqual(head.status, 'running', 'the status seat holds the state word')
            assert.isTrue(head.folded, 'the command and the log path sit in Details')
            assert.isFalse(head.outside, 'the log path is not laid out in the row itself')
            assert.strictEqual(head.commandLine, 'nowrap', 'the row keeps the command to one line')
            yield* shoot('')

            // A 360 px pane on the same page: the populated row, its open Details and the page itself fit.
            yield* Effect.promise(() => page.setViewportSize({ width: 360, height: 800 }))
            yield* Effect.promise(() => page.locator(`[data-process="${running}"] summary`).click())
            const narrow = yield* measureRow(page, running)
            assert.isAtMost(narrow.page, 0, `the page fits a 360 px pane (overflows by ${narrow.page} px)`)
            assert.isAtMost(narrow.row, 0, `the row fits a 360 px pane (overflows by ${narrow.row} px)`)
            assert.isAtMost(narrow.details, 0, `Details fit a 360 px pane (overflows by ${narrow.details} px)`)
            assert.isAtMost(Math.max(...narrow.values), 0, `every Details value wraps inside the pane (${narrow.values.join(', ')})`)

            // Logs on the failed process: its own output, and the record it read is exactly the record it still holds.
            // A failed process sits in the closed 'N finished' group under the running one, so a person opens it first.
            const before = state(yield* doorReads(page), failed)
            yield* Effect.promise(() => page.locator('[data-processes-finished] > summary').click())
            yield* Effect.promise(() => page.locator(`[data-process="${failed}"] [data-process-action="logs"]`).click())
            yield* seeText(page, `[data-logs="${failed}"]`, 'boom-from-log')
            yield* seeText(page, `[data-process="${failed}"]`, 'failed')
            const after = state(yield* doorReads(page), failed)
            assert.deepStrictEqual(after, before, 'reading a failed process log changes nothing about the process')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#processes-error').innerText()), '', 'reading logs reports no error')

            // Leave the installation clean: the log pane closes, the dev server stops, and the supervisor with it.
            yield* Effect.promise(() => page.locator('[data-action="close-logs"]').click())
            yield* Effect.promise(() => page.locator(`[data-process="${running}"] [data-process-action="stop"]`).click())
            yield* seeText(page, `[data-process="${running}"]`, 'stopped')
            yield* call('processes.shutdown', { confirm: true })
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports with two real processes each.
      180_000,
    )
  })
})
