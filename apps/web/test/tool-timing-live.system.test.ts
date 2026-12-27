import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { fill, openSession, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'
import { openFolds } from '@notrecode/web-testing/folds'

/**
 * The running half of the turn footer's tool timing (plans/17 AD4, VISION §10.27): `timeline.tool.meta` says
 * `<clock> · running` while a call is still out, and `<clock> · <duration>` once it comes back, and the turn ends with
 * exactly one footer. `timeline-cards.system.test.ts` proves the finished label after a turn completed; nothing proved
 * the label a person sees *during* a call, which is the state AD4 names.
 *
 * A call is held by the scratch plugin `fixtures/g2-held-tool.ts`, loaded through `NOTRECODE_WEB_PLUGINS`: its one
 * read-only tool answers only once the test writes the file named by `NOTRECODE_G2_GATE`, so the browser watches the real
 * label for as long as the test needs, with no sleep and no test hook in the product. The negative control runs the same
 * fixture with that plugin's `NOTRECODE_G2_HIDE_TIMING=1`, which filters the timing slot item out of `ui.contributions`:
 * the row is drawn, running, with no timing beside it, so the running assertion has nothing to find.
 */

const viewports: ReadonlyArray<Viewport & { readonly cell: string }> = [
  { cell: 'desktop-light', name: 'desktop', width: 1280, height: 800 },
  { cell: 'desktop-dark', name: 'desktop dark', width: 1280, height: 800, colorScheme: 'dark' },
  { cell: 'phone-light', name: 'phone', width: 390, height: 844, touch: true },
  { cell: 'phone-dark', name: 'phone dark', width: 390, height: 844, touch: true, colorScheme: 'dark' },
]

/** The scratch plugin, as the dev entry loads it: a module path, not an import. */
const fixture = `${import.meta.dirname}/fixtures/g2-held-tool.ts`

/** The scratch tool's operation, and the name the model calls it by: the loop spells an id with underscores. */
const operation = 'g2.hold'
const tool = 'g2_hold'

/** The answer after the call returns: the turn is two steps, one tool call and one answer. */
const answer = 'Held the call, then released it.'

const turns = [{ toolCalls: [{ name: tool, params: {} }] }, { text: [answer] }]

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`

/** One `notre` command on the session's home: the same installation the browser drives. */
const notre = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cliMain, ...options.args], {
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

/** The agent the session runs, with exactly the tools a scripted turn calls: the setting the config built-in serves. */
const grant = (home: string, tools: ReadonlyArray<string>) =>
  works({ home, args: ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools }])] })

/** One attribute of the first element a selector matches. */
const attribute = (page: Page, selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))

/** The timing labels the page draws, one per tool row, in document order. */
const labels = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .evaluateAll(elements => elements.map(element => ({ state: element.getAttribute('data-tool-timing'), text: element.textContent ?? '' }))),
  )

/** A finished call's duration: `840ms`, `3.2s`, `1m 04s`. */
const finished = /^(?:\d+(?:\.\d+)?(?:ms|s)|\d+m \d{2}s)$/u

describe('web: the tool timing while a call runs', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'reads `running` while the call is held and its finished timing once it is released, with one footer, at 1280 and 390 px in both schemes',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-g2-gate-' })
          const gate = path.join(scratch, 'released')
          // The captures live in their own folder: a run creating it must not disturb the committed evidence.
          const artifacts = path.join(import.meta.dirname, '..', 'artifacts', 'g2-tool-timing')
          yield* fs.makeDirectory(artifacts, { recursive: true })

          const script = JSON.stringify(viewports.flatMap(() => turns))
          const { paths, open, pageErrors, home } = yield* openSession(script, {
            env: { NOTRECODE_WEB_PLUGINS: fixture, NOTRECODE_G2_GATE: gate },
          })
          yield* grant(home, [operation])
          for (const viewport of viewports) {
            // The gate is closed before the turn: the call is held until this cell's assertions have seen it run.
            if (yield* fs.exists(gate)) yield* fs.remove(gate)
            const page = yield* open(viewport)
            const shoot = (when: string) => paths.shoot(page, `g2-tool-timing/${viewport.cell}-${when}.png`)

            yield* fill(page, '#message-draft', `Hold the ${viewport.name} call`)
            yield* press(page, '#message-draft', 'Enter')

            // A lone running call draws as a group of one (`groupCalls`, owner 2026-12-11): the head names the call while
            // it is out, and the line with its timing is one press away. The head is what a person sees first.
            yield* seeVisible(page, '[data-part="calls-head"][data-status="running"]', 30_000)
            yield* Effect.promise(() => page.locator('[data-part="calls-head"]').first().click())
            yield* seeVisible(page, '[data-part="call-line"][data-status="running"]', 30_000)
            yield* seeVisible(page, '[data-part="tool-meta"] [data-tool-timing="running"]', 30_000)
            const running = yield* labels(page, '[data-part="tool-meta"] [data-tool-timing]')
            assert.strictEqual(running.length, 1, 'one timing beside the one held call')
            assert.strictEqual(running[0]?.state, 'running', 'the call is out, so the label is not `done`')
            assert.strictEqual(running[0]?.text, 'running', `the label says the call still runs: ${running[0]?.text ?? ''}`)
            // The footer is the *turn's*: a call still out has not ended the turn, so the thread draws none yet.
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="turn-footer"]').count()), 0, 'no footer while the turn runs')
            yield* shoot('01-running')

            // Released, the same call returns: the label turns into the finished timing, and the turn ends once.
            yield* fs.writeFileString(gate, 'released')
            yield* seeText(page, '#messages', answer)
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            // The run ended: its settled call folds under one "Worked for" row, opened to read it.
            yield* openFolds(page)
            yield* seeVisible(page, '[data-part="tool"] [data-tool-timing="done"]', 30_000)

            assert.strictEqual(yield* attribute(page, '[data-part="tool"]', 'data-status'), 'done', 'the row finished')
            const settled = yield* labels(page, '[data-part="tool"] [data-tool-timing]')
            assert.strictEqual(settled.length, 1, 'still one timing beside the one call')
            assert.strictEqual(settled[0]?.state, 'done', 'no label still says `running`')
            assert.match(settled[0]?.text ?? '', finished, `the label is the duration: ${settled[0]?.text ?? ''}`)

            // One turn, one footer; the scratch tool is neither a command nor a file read, so it is one other call.
            // Its fold already says "1 tool call", so the footer stays quiet instead of repeating it (dogfood 2026-12-04 #7).
            yield* seeAttached(page, '[data-part="turn-footer"] [data-turn-summary="quiet"]')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="turn-footer"]').count()), 1, 'one footer per turn')
            yield* shoot('02-settled')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process (Vite and the runtime), Chromium, one CLI boot on the same home, four cells of a turn
      // that is held until its own running label is on screen.
      240_000,
    )
  })
})

describe('web: the tool timing with its slot item filtered out', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the running row with no timing beside it, so the running assertion finds nothing',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-g2-gate-' })
          const gate = path.join(scratch, 'released')

          const { open, pageErrors, home } = yield* openSession(JSON.stringify(turns), {
            env: { NOTRECODE_WEB_PLUGINS: fixture, NOTRECODE_G2_GATE: gate, NOTRECODE_G2_HIDE_TIMING: '1' },
          })
          yield* grant(home, [operation])
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })

          yield* fill(page, '#message-draft', 'Hold the call with the timing UI off')
          yield* press(page, '#message-draft', 'Enter')
          // The row is the product's, drawn and running, and opened as a person opens it: only the timing beside it is
          // gone (a lone running call draws as a group of one, `groupCalls`).
          yield* seeVisible(page, '[data-part="calls-head"][data-status="running"]', 30_000)
          yield* Effect.promise(() => page.locator('[data-part="calls-head"]').first().click())
          yield* seeVisible(page, '[data-part="call-line"][data-status="running"]', 30_000)
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-tool-timing]').count()), 0, 'no timing beside the running row')

          // The assertion the case above makes must fail here: there is no `running` label to find. Bounded, because
          // finding one would be the defect.
          const found = yield* Effect.promise(() =>
            page
              .locator('[data-tool-timing="running"]')
              .waitFor({ state: 'visible', timeout: 2_000 })
              .then(
                () => true,
                () => false,
              ),
          )
          assert.strictEqual(found, false, 'with the timing slot item filtered out, the running label is never drawn')

          // The turn still finishes: the fixture holds the call, it does not break it, and the footer (another slot) stays.
          yield* fs.writeFileString(gate, 'released')
          yield* seeText(page, '#messages', answer)
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-tool-timing]').count()), 0, 'no timing after the call either')
          // One other tool call, which the fold already counts: the footer slot stays, quiet.
          yield* seeAttached(page, '[data-part="turn-footer"] [data-turn-summary="quiet"]')
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-part="turn-footer"]').count()),
            1,
            'the turn footer is another slot item and stays',
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium, one CLI boot, and one turn held until its row is on screen.
      120_000,
    )
  })
})
