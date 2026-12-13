import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { chromium, type Page } from '@playwright/test'
import { openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'
import { writeScreenshotReported } from '@notrecode/web-testing'
import { mintOwnerLink, servedBundle, startServe } from './served-app.ts'

/**
 * Settings › Harnesses on a real `notre serve`, signed in as its owner: a scratch `HOME` and `PATH` whose `claude` is a real
 * npm global package and whose `opencode` is a plain script in its own directory. Neither is a CLI notrecode drives on this
 * machine, so the test proves the rule the panel is built on — the row with its installed version and owner, and the step
 * a person runs, never a button that cannot honour it. No registry lookup is made: "Check for updates" is the person's
 * own press.
 *
 * The panel's update plan needs a grant on this machine (`harness.updatePlan` sits behind `maintenance.requireGrant`), and
 * the owner holds it; the dev host's static token is a participant that holds none, so this is the owner's view, served.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const executable = (body: string) => `#!/bin/sh\n${body}\n`

/**
 * The machine under test: `<root>/prefix/lib/node_modules/@anthropic-ai/claude-code/bin/claude` (what proves npm owns it)
 * and `<root>/manual/opencode` (a hand-placed script, which no installer owns), each reachable from `PATH`.
 */
const machine = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = path.join(root, 'bin')
    const write = (at: string, body: string) =>
      fs
        .makeDirectory(path.dirname(at), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(at, executable(body))), Effect.andThen(fs.chmod(at, 0o755)))
    const claude = path.join(root, 'prefix', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude')
    yield* write(claude, `printf '2.1.314 (Claude Code)\\n'`)
    const opencode = path.join(root, 'manual', 'opencode')
    yield* write(opencode, `printf '0.9.1\\n'`)
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* fs.symlink(claude, path.join(bin, 'claude'))
    yield* fs.symlink(opencode, path.join(bin, 'opencode'))

    return { bin }
  })

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

/** The committed reference screenshots next to the web app's others, refreshed only with `NOTRECODE_SCREENSHOTS=1`. */
const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const path = yield* Path.Path
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled' }))
    yield* writeScreenshotReported({ file: path.resolve(import.meta.dirname, '..', 'artifacts', name), bytes })
  })

/** Whether a selector matches nothing: an absence assertion cannot wait for what should never appear. */
const absent = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .count()
      .then(count => count === 0),
  )

describe('Settings › Harnesses', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists every CLI with its version and owner, and gives an install notrecode does not drive its step instead of a button',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-harnesses-' }))
          const home = path.join(scratch, 'home')
          // The served process runs from an empty directory: `GET /` can only answer from the assets the bundle carries.
          const outside = path.join(scratch, 'outside')
          const { bin } = yield* machine(scratch)
          for (const directory of [home, outside]) yield* fs.makeDirectory(directory, { recursive: true })
          const bundle = yield* servedBundle
          // Every profile variable is pinned under the scratch home and `PATH` holds the fixture alone: an inherited one
          // would read the developer's CLIs, and a machine where another installer owns one of them (`nix` does, here)
          // earns it a `ready` row with nothing to do with this fixture — hence an "Update all" the panel is right to draw.
          const serve = yield* Effect.acquireRelease(
            startServe({
              bundle: path.join(bundle, 'notre.mjs'),
              home,
              cwd: outside,
              env: {
                PATH: bin,
                CODEX_HOME: path.join(home, '.codex'),
                CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
                COPILOT_HOME: path.join(home, '.copilot'),
                VIBE_HOME: path.join(home, '.vibe'),
                XDG_DATA_HOME: path.join(home, '.local', 'share'),
              },
            }),
            ({ child }) => child.kill().pipe(Effect.ignore),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []

          for (const viewport of viewports) {
            const page = yield* Effect.promise(() =>
              browser.newPage({
                viewport: { width: viewport.width, height: viewport.height },
                reducedMotion: 'reduce',
                hasTouch: viewport.touch === true,
                isMobile: viewport.touch === true,
              }),
            )
            page.on('pageerror', error => pageErrors.push(error.message))
            // The owner opens the one-use link `notre serve` would print, as a fresh document.
            const link = yield* mintOwnerLink({ url: serve.url, home })
            yield* Effect.promise(() => page.goto(link))
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Harnesses')
            // One row per CLI, with the version the executable prints and who installed it — evidence, not a guess.
            yield* seeAttached(page, '#harnesses [data-provider="claude"]')
            yield* seeText(page, '#harnesses-installed-claude', '2.1.314')
            yield* seeText(page, '#harnesses-owner-claude', 'npm')
            yield* seeText(page, '#harnesses-owner-opencode', 'Manual')
            // No registry reading was made, so no row has a target version: no button claims one it cannot honour.
            assert.isTrue(yield* absent(page, '#harnesses-update-claude'), 'a row with no target version offers no Update button')
            assert.isTrue(yield* absent(page, '#harnesses-update-all'), 'nothing ready means no Update all')
            // The step a person runs stays in the row, where reading it costs nothing.
            // The step a person runs sits behind the row's How to update (PP4, r14-img6).
            yield* Effect.promise(() => page.locator('#harnesses-details-opencode').click())
            yield* seeText(page, '#harnesses-hint-opencode', 'the way it was installed')
            // The opt-in registry lookup is the person's own press, and it is reachable by keyboard.
            yield* seeText(page, '#harnesses-check', 'Check for updates')
            yield* Effect.promise(() => page.locator('#harnesses-check').focus())
            assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => document.activeElement?.id)), 'harnesses-check')
            yield* shoot(page, `harnesses-${viewport.name}-01-panel.png`)
            // Drawing the panel is all it does: no update ran, and the CLI still reports the version it had.
            assert.isTrue(yield* absent(page, '#harnesses-done'), 'opening the panel updates nothing')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: builds the CLI bundle with its web UI (23-60 s on an idle machine, as the served Elsewhere proof
      // measured), boots a real `notre serve`, signs in and opens the panel at two viewports.
      420_000,
    )
  })
})
