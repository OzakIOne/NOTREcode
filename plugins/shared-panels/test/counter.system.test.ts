import { assert, describe, it } from '@effect/vitest'
import { checkout } from '@notrecode/cli-testing/checkout'
import { buildIslands } from '@notrecode/web/island-build'
import {
  bothViewports,
  callerAt,
  desktop,
  launchBrowser,
  mintOwnerLink,
  phone,
  platform,
  runNotre,
  servedBundle,
  servedPairedTools,
  shootInto,
  startServe,
  type Viewport,
  waitStep,
  webmcpBrowser,
} from '@notrecode/web-testing'
import type { Page } from '@playwright/test'
import { Cause, Effect, FileSystem, Path, Schema } from 'effect'

/**
 * The counter of `test/counter`, the README's example, built and installed as anybody's plugin is (`notre plugins add`,
 * isolated by default), on the real `notre serve`: two copies side by side on a desktop and one on a phone keep one
 * number without a reload, another thread has a number of its own, a closed copy stops reading the page's connection,
 * and with `shared-panels` off the panel still draws and says so. `NOTRECODE_SCREENSHOTS=1` writes
 * `plugins/shared-panels/artifacts/counter-<viewport>-<scheme>.webp`.
 */

const Created = Schema.Struct({ id: Schema.String })
const State = Schema.Struct({
  layout: Schema.Struct({
    groups: Schema.Array(Schema.Struct({ id: Schema.String, panels: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })),
  }),
})
const schemes = ['light', 'dark'] as const
const off = 'Changes here are not saved: the plugin that saves them is off. Enable it with notre plugins enable shared-panels.'

/** The counters the page shows; a panel behind another one on a phone is not one of them. */
const counters = (page: Page) =>
  page
    .locator('[data-wb-body]')
    .filter({ has: page.locator('output[aria-label="Seats to book"]') })
    .filter({ visible: true })

/**
 * Waits until the server holds the page's layout with `copies` panels of `kind`. A page saves its layout 400 ms after the
 * last change and keeps its own copy once the server took it (`drawn-layout.ts`); this test arranges and reloads within a
 * second, so a reload before that save would draw the older layout (ctrcpy7m).
 */
const savedWith = (page: Page, step: string, copies: number, kind = 'counter') =>
  Effect.tryPromise({
    try: () =>
      page.waitForFunction(
        wanted => {
          // Each panel of the kept copy names its kind once.
          const named = new RegExp(`"kind":"${wanted.kind}"`, 'gu')
          return Object.entries(localStorage).some(
            ([key, value]) => key.startsWith('notrecode.layout.drawn.') && (value.match(named) ?? []).length === wanted.copies,
          )
        },
        { kind, copies },
        { timeout: 45_000 },
      ),
    catch: cause => new Error(`${step}: the layout with ${String(copies)} ${kind} panels is not saved`, { cause }),
  }).pipe(Effect.orDie)

/** The panel of a plugin's own sandboxed frame: the iframe it draws, and what it shows of the panel it keeps its values in. */
const board = (page: Page) => page.frameLocator('[data-wb-frame="Seats board"]')
const seats = (page: Page) => board(page).locator('output[aria-busy="false"]')

/** Waits until the frame says `count`, which only the panel of its thread can tell it. A failure quotes the frame. */
const boardSays = (page: Page, step: string, count: number) =>
  waitStep({ page, step, locator: seats(page).filter({ hasText: new RegExp(`^${String(count)}$`, 'u') }), timeout: 60_000 }).pipe(
    Effect.catchCause(cause =>
      Effect.promise(async () => {
        const shown = await board(page)
          .locator('body')
          .innerText()
          .catch(() => 'no body')
        const lines = await page.locator('[data-wb-frame-notice]').allInnerTexts()
        throw new Error(`${step}: the frame shows ${JSON.stringify(shown)}, under the line ${JSON.stringify(lines)}`, { cause: Cause.squash(cause) })
      }),
    ),
  )

const pressBoard = (page: Page, name: 'One seat less' | 'One seat more') => Effect.promise(() => board(page).getByRole('button', { name, exact: true }).click())

/** Waits until the page shows exactly `copies` counters and each of them says `count`. */
const shows = Effect.fn('counter shows')(function* (page: Page, step: string, copies: number, count: number) {
  for (let copy = 0; copy < copies; copy++)
    yield* waitStep({
      page,
      step: `${step}: copy ${String(copy + 1)} says ${String(count)}`,
      locator: counters(page)
        .nth(copy)
        .locator('output[aria-busy="false"]')
        .filter({ hasText: new RegExp(`^${String(count)}$`, 'u') }),
    })
  assert.strictEqual(yield* Effect.promise(() => counters(page).count()), copies, `${step}: the counters on the page`)
})

const press = (page: Page, copy: number, name: 'One seat less' | 'One seat more') =>
  Effect.promise(() => counters(page).nth(copy).getByRole('button', { name, exact: true }).click())

const connected = (page: Page, step: string) =>
  waitStep({ page, step, locator: page.locator('#connection[data-status="connected"]'), state: 'attached', timeout: 60_000 })

declare global {
  // oxlint-disable-next-line no-var -- the page's window keeps the counter island's count of stopped streams (`test/counter/src/ui/panel.ts`)
  var __notrecodeCounterStops: number | undefined
}

/** The streams the page has stopped so far: the counter's own count, kept on the window the island writes it to. */
const stopsIn = (page: Page) => Effect.promise(() => page.evaluate(() => globalThis.__notrecodeCounterStops ?? 0))

/** Waits until one more stream stopped than `before`: closing the panel interrupted the island's own fiber. */
const seeInterrupted = (page: Page, step: string, before: number) =>
  Effect.tryPromise({
    try: () =>
      page.waitForFunction(count => (globalThis.__notrecodeCounterStops ?? 0) > count, before, {
        timeout: 15_000,
      }),
    catch: cause => new Error(`${step}: the closed panel's stream was not interrupted`, { cause }),
  }).pipe(Effect.orDie)

describe('web: a counter from an installed plugin, in two browsers', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every copy follows, a reload and another thread keep their numbers, and without shared-panels it says that nothing is saved',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-counter-' })
          const home = path.join(scratch, 'home')
          const cwd = path.join(scratch, 'project')
          for (const directory of [home, cwd]) yield* fs.makeDirectory(directory)
          // Off by default; this test opens and copies panels through the page's own commands.
          yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { builtin: { webmcp: { enabled: true } } } }))

          // Built beside the folder it copies: the build finds what the view imports in this package's `node_modules`.
          const root = path.join(yield* fs.makeTempDirectoryScoped({ directory: import.meta.dirname, prefix: 'built-counter-' }), 'counter')
          yield* fs.copy(path.join(import.meta.dirname, 'counter'), root)
          yield* buildIslands({ root, islands: [{ entry: 'src/ui/panel.ts', name: 'panel' }] })
          const source = path.join(scratch, 'counter')
          yield* fs.copy(root, source)

          // An install resolves the runtime's packages beside the CLI, as it does under apps/cli/dist.
          const dist = yield* fs.makeTempDirectoryScoped({ directory: (yield* checkout).cli, prefix: 'counter-' })
          yield* fs.copy(yield* servedBundle, path.join(dist, 'bundle'))
          const bundle = path.join(dist, 'bundle', 'notre.mjs')
          const installed = yield* runNotre({ home, cwd, bundle, args: ['plugins', 'add', source] })
          assert.strictEqual(installed.code, 0, `${installed.stdout}\n${installed.stderr}`)

          const { url } = yield* Effect.acquireRelease(startServe({ bundle, home, cwd, env: {} }), ({ child }) => child.kill().pipe(Effect.ignore))
          const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
          const request = callerAt({ origin: url, token })
          const call = Effect.fnUntraced(function* (operation: string, input: Schema.Json) {
            const { ok, body } = yield* request(operation, input)
            assert.isTrue(ok, `${operation}: ${JSON.stringify(body)}`)

            return body
          })
          const threadOf = (title: string) => Effect.map(call('threads.create', { title }), body => Schema.decodeUnknownSync(Created)(body).id)
          const evening = yield* threadOf('Seats for the evening')
          const matinee = yield* threadOf('Seats for the afternoon')

          const browser = yield* launchBrowser({ args: webmcpBrowser })
          const errors: Array<string> = []
          const visit = Effect.fnUntraced(function* (page: Page, thread: string) {
            yield* Effect.promise(() => page.goto(`${url}/?thread=${encodeURIComponent(thread)}`))
            yield* connected(page, 'the thread is open')
            yield* waitStep({ page, step: 'the thread is drawn', locator: page.locator('#message-draft') })
          })
          const signIn = Effect.fnUntraced(function* (viewport: Viewport) {
            const touch = viewport.touch ?? false
            const context = yield* Effect.acquireRelease(
              Effect.promise(() =>
                browser.newContext({
                  viewport: { width: viewport.width, height: viewport.height },
                  reducedMotion: 'reduce',
                  hasTouch: touch,
                  isMobile: touch,
                }),
              ),
              opened => Effect.promise(() => opened.close()),
            )
            const page = yield* Effect.promise(() => context.newPage())
            page.on('pageerror', error => errors.push(`${viewport.name}: ${error.message}`))
            page.on('console', message => {
              if (message.type() === 'error') errors.push(`${viewport.name}: ${message.text()} at ${message.location().url.split('?')[0] ?? ''}`)
            })
            const link = yield* mintOwnerLink({ url, home })
            yield* Effect.promise(() => page.goto(link))
            yield* connected(page, `${viewport.name} is signed in`)
            yield* visit(page, evening)

            return page
          })
          /** The page's own commands, as the palette runs them: the panel gets the thread that is open. */
          const commandsOf = Effect.fnUntraced(function* (page: Page, viewport: Viewport) {
            const tools = yield* servedPairedTools(page, viewport, { url, token })
            const run = Effect.fnUntraced(function* (command: string, input: Schema.Json) {
              const answer = yield* tools.call(command, input)
              assert.isFalse(answer.isError, `${command}: ${answer.content[0]?.text ?? ''}`)

              return answer.structuredContent
            })

            return { run, openCounter: run('page.panel.open', { kind: 'counter' }) }
          })

          // 1. The desktop has the thread and two copies side by side, the phone has one.
          const wide = yield* signIn(desktop)
          const small = yield* signIn(phone)
          const onWide = yield* commandsOf(wide, desktop)
          yield* onWide.openCounter
          yield* shows(wide, 'step 1, desktop', 1, 0)
          const { layout } = Schema.decodeUnknownSync(State)(yield* onWide.run('page.state', {}))
          const group = layout.groups.find(each => each.panels.some(panel => panel.kind === 'counter'))
          const panel = group?.panels.find(each => each.kind === 'counter')
          assert.isDefined(panel, 'the counter is in the layout')
          yield* onWide.run('page.layout.move', { panel: panel?.id ?? '', to: { _tag: 'Edge', group: group?.id ?? '', edge: 'right' }, copy: true })
          yield* shows(wide, 'step 1, desktop', 2, 0)
          yield* waitStep({ page: wide, step: 'step 1: the thread is beside them', locator: wide.locator('#message-draft') })
          yield* (yield* commandsOf(small, phone)).openCounter
          yield* shows(small, 'step 1, phone', 1, 0)
          for (const name of ['One seat less', 'One seat more']) {
            const box = yield* Effect.promise(() => counters(small).getByRole('button', { name, exact: true }).boundingBox())
            assert.isAtLeast(Math.min(box?.width ?? 0, box?.height ?? 0), 44, `${name} is large enough for a finger`)
          }

          // 2. A press in one copy shows in the other and on the phone, and the other way round. Nobody reloads.
          for (const count of [1, 2, 3]) {
            yield* press(wide, 0, 'One seat more')
            yield* shows(small, 'step 2, phone after the desktop', 1, count)
            yield* shows(wide, 'step 2, desktop after its first copy', 2, count)
          }
          yield* press(small, 0, 'One seat less')
          yield* shows(wide, 'step 2, desktop after the phone', 2, 2)
          yield* shows(small, 'step 2, phone after its own press', 1, 2)

          // 3. A reload shows the same number. Each scheme is one, and the picture of it.
          const shootTo = shootInto({ directory: path.resolve(import.meta.dirname, '../artifacts') })
          for (const viewport of bothViewports) {
            const page = viewport === desktop ? wide : small
            for (const colorScheme of schemes) {
              yield* Effect.promise(() => page.emulateMedia({ colorScheme }))
              yield* savedWith(page, `step 3, ${viewport.name} before a reload`, viewport === desktop ? 2 : 1)
              yield* Effect.promise(() => page.reload())
              yield* connected(page, `step 3, ${viewport.name} after a reload`)
              yield* shows(page, `step 3, ${viewport.name} after a reload`, viewport === desktop ? 2 : 1, 2)
              yield* shootTo(page, `counter-${viewport.name}-${colorScheme}.png`)
            }
          }

          // 4. The counter of another thread starts empty, and the first one keeps its number.
          yield* visit(small, matinee)
          yield* (yield* commandsOf(small, phone)).openCounter
          yield* shows(small, 'step 4, another thread', 1, 0)
          yield* press(small, 0, 'One seat more')
          yield* shows(small, 'step 4, another thread after a press', 1, 1)
          yield* shows(wide, 'step 4, the first thread', 2, 2)

          // 5. A closed copy stops reading. The island is built from the plugin's own source and reads the page's lent
          // modules, so the number it draws comes from a Stream over the page's connection: closing the panel has to
          // interrupt that stream, not leave it running behind a panel nobody sees.
          const stopped = yield* stopsIn(wide)
          // The reloads of step 3 ended the pairing `onWide` was minted with: this step pairs again, as the phone does.
          yield* (yield* commandsOf(wide, desktop)).run('page.layout.close', { panel: panel?.id ?? '' })
          yield* shows(wide, 'step 5, desktop after a close', 1, 2)
          yield* seeInterrupted(wide, 'step 5, desktop', stopped)

          // 6. Without the plugin that saves them, the panels stay and say what to do.
          yield* call('plugins.disable', { id: 'shared-panels' })
          for (const { page, copies, count } of [
            { page: wide, copies: 1, count: 2 },
            { page: small, copies: 1, count: 1 },
          ]) {
            for (let copy = 0; copy < copies; copy++) {
              const line = counters(page).nth(copy).getByRole('status').filter({ hasText: off })
              yield* waitStep({ page, step: `step 6: copy ${String(copy + 1)} says that nothing is saved`, locator: line, timeout: 60_000 })
              yield* waitStep({
                page,
                step: 'step 6: the command reads as one',
                locator: line.locator('code', { hasText: 'notre plugins enable shared-panels' }),
              })
              yield* waitStep({ page, step: 'step 6: the command has its button', locator: line.getByRole('button', { name: 'Enable shared-panels' }) })
            }
            yield* shows(page, 'step 6, still drawn', copies, count)
          }

          // 7. A plugin's own sandboxed panel that declares `shared`: the frame keeps its values in the thread's panel of
          // the kind, not on the page, so the phone and a reload read what the desktop set. The fixture seeds it
          // (`test/counter/ui/`): no shipped plugin declares a shared frame yet (plans/work/pages-that-remember.md, ^pgshp6vw).
          // Two pages of their own: turning the plugin back on spends the pairing of the ones above.
          yield* call('plugins.enable', { id: 'shared-panels' })
          const boardWide = yield* signIn(desktop)
          const boardSmall = yield* signIn(phone)
          yield* (yield* commandsOf(boardWide, desktop)).run('page.panel.open', { kind: 'counter.board' })
          const boardDrawn = (page: Page, step: string) =>
            waitStep({
              page,
              step,
              locator: page.locator('[data-wb-frame="Seats board"][data-wb-frame-ready]'),
              timeout: 60_000,
            })
          yield* boardDrawn(boardWide, 'step 7: the board frame is drawn')
          yield* boardSays(boardWide, 'step 7: the board reads the panel of the thread', 0)
          yield* pressBoard(boardWide, 'One seat more')
          yield* boardSays(boardWide, 'step 7: the board after the desktop press', 1)

          // The phone opens the same panel of the same thread and shows the number the desktop set, without a reload.
          yield* (yield* commandsOf(boardSmall, phone)).run('page.panel.open', { kind: 'counter.board' })
          yield* boardDrawn(boardSmall, 'step 7: the board frame is drawn on the phone')
          yield* boardSays(boardSmall, 'step 7: the phone reads the same panel', 1)
          yield* pressBoard(boardSmall, 'One seat more')
          yield* boardSays(boardSmall, 'step 7: the phone after its own press', 2)
          yield* boardSays(boardWide, 'step 7: the desktop follows the phone', 2)

          // No reload here: a shared frame drawn before its panel opens loses its one ask (^pgfrask2).
          // The strip this test's own pairing leaves, hidden as a person hides it: the pictures are of the panel.
          for (const page of [boardWide, boardSmall]) {
            yield* Effect.promise(() =>
              page
                .locator('[data-webmcp-pairing]')
                .getByRole('button', { name: 'Hide' })
                .click({ timeout: 2_000 })
                .catch(() => undefined),
            )
          }
          yield* shootTo(boardWide, 'sandboxed-panel-desktop.png')
          yield* shootTo(boardSmall, 'sandboxed-panel-phone.png')

          // 8.
          assert.deepStrictEqual(errors, [], 'step 8: no console and no page had an error')
        }).pipe(Effect.scoped),
      // Builds a panel and the served CLI, installs the plugin and drives one server and two browsers.
      300_000,
    )
  })
})
