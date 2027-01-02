import { fixtureClis } from '@notrecode/cli-testing/fixture-clis'
import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { DevSession, platform, seeVisible, SessionLayer, shootInto, type Viewport } from '@notrecode/web-testing'
import { makeGit } from '@notrecode/workspace/git'
import { Effect, FileSystem, Layer, Path } from 'effect'

/**
 * Where a thread runs, with a provider cloud, in a scratch home. Two sessions, one per folder the thread can have:
 * - no folder: "Runs on" lists Codex cloud and Claude Code cloud under Provider clouds, both disabled with their reason,
 *   and a click opens no sheet;
 * - a scratch git repository with a github.com origin: Claude Code cloud is ready for the folder and its sheet opens;
 *   Codex cloud stays unavailable, because no Codex account is turned on.
 * No real CLI or account is reached: `fixtureClis` puts its own `codex` and `claude` on PATH.
 * Pictures land in `plugins/cloud-sessions/artifacts/where-runs/after/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const text = 'Check the release notes'
// The same chip the popovers test reads: the start bar's "Runs on" button.
const chip = '[data-part="start-bar-row"] button[data-start-host]'
const codexRow = '[data-cloud-option="cloud:codex"]'
const claudeRow = '[data-cloud-option="cloud:claude"]'
// A sheet is a popover portaled to the page: its wrapper (`data-cloud-sheet`) and its dialog box have no size, so the sheet's text is read.
const sheetText = '#thread-cloud-popover >> text=Claude Code cloud'
const noFolder = 'This thread has no folder of a git repository to start from.'
const noCodexAccount = 'No Codex account is turned on'
const claudeAccount = 'claude-demo'
// A made-up Codex account: an invented id and name, never a real one, and it is never sent anything.
const codexAccount = 'codex-demo'

const artifacts = (path: Path.Path) => path.resolve(import.meta.dirname, '..', 'artifacts')
const press = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())
const textOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).textContent()).pipe(Effect.map(words => words ?? ''))
const isDisabled = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).isDisabled())

/** A scratch git repository with one commit and an origin on github.com: the folder a thread starts from. */
const scratchRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-where-runs-repo-' }))
  const git = yield* makeGit({ environment: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
  const run = (...args: string[]) => git.text(args, { cwd: dir })
  yield* run('init', '-b', 'main')
  yield* run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial')
  yield* run('remote', 'add', 'origin', 'https://github.com/example/where-runs.git')
  yield* run('update-ref', 'refs/remotes/origin/main', 'HEAD')

  return dir
})

/**
 * One dev session for a folder choice: the fixture CLIs on PATH (no real `codex` or `claude` is reached), and, with a repo,
 * the page's last chosen folder set to it. The Claude fixture profile is there only for the session that adds the account.
 */
const sessionWith = (folder: 'none' | 'repo' | 'codex') =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-where-runs-' })
      const clis = yield* fixtureClis({
        root,
        home: root,
        profiles: folder === 'repo' ? { [claudeAccount]: { loggedIn: true } } : folder === 'codex' ? { [codexAccount]: { loggedIn: true } } : {},
      })
      // The server's workspace is the repository itself: the page reads a folder only inside that workspace, and the
      // `--project` argument is also the folder this browser chose last.
      const project = folder === 'none' ? {} : { devArgs: ['--project', yield* scratchRepo] }

      return SessionLayer({
        script: JSON.stringify([{ text: ['Done.'] }]),
        env: { PATH: `${clis}:${process.env.PATH ?? ''}` },
        artifacts: artifacts(path),
        ...project,
      })
    }),
  ).pipe(Layer.provide(platform))

describe('web: Runs on lists the provider clouds; with no folder each stays disabled and opens nothing', () => {
  it.layer(sessionWith('none'), { excludeTestServices: true, timeout: '120 seconds' })(it => {
    it.effect(
      'Codex cloud and Claude Code cloud are listed disabled with their reason; clicking either opens no sheet',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const shoot = shootInto({ directory: `${artifacts(yield* Path.Path)}/where-runs/after` })
          // cloud-sessions is a built-in that is off on a fresh home (`enabledByDefault: false`). Turned on through the running
          // server, as settings.system.test does, and its answer is checked before any page opens.
          yield* invoke('plugins.enable', { id: 'cloud-sessions' })
          // SAFETY: `cloud.places` answers the `{ places }` shape its contract declares; the assertion below reads only `provider`.
          const answer = (yield* invoke('cloud.places', {})) as { readonly places: ReadonlyArray<{ readonly provider: string }> }
          assert.deepStrictEqual(
            answer.places.map(place => place.provider),
            ['codex', 'claude'],
            'cloud.places lists the two provider clouds once cloud-sessions is on',
          )

          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* seeVisible(page, chip, 15_000)
            yield* Effect.promise(() => page.locator('#message-draft').fill(text))
            yield* press(page, chip)
            yield* seeVisible(page, codexRow, 15_000)
            const codexWords = yield* textOf(page, codexRow)
            const claudeWords = yield* textOf(page, claudeRow)
            assert.include(codexWords, 'Codex cloud', 'the Codex row is named')
            assert.include(codexWords, noFolder, 'the Codex row names why it cannot start')
            assert.include(claudeWords, 'Claude Code cloud', 'the Claude Code row is named')
            assert.include(claudeWords, noFolder, 'the Claude Code row names why it cannot start')
            // The reason is a second line under each name, on a desktop too: visible, not only in a hover tip.
            for (const row of [codexRow, claudeRow]) {
              assert.isTrue(yield* Effect.promise(() => page.locator(`${row} [data-cloud-detail]`).isVisible()), `${row} shows its reason on ${viewport.name}`)
            }
            yield* shoot(page, `${viewport.name}-menu.png`)

            // Unavailable on both rows: disabled, and a click opens no sheet.
            for (const row of [codexRow, claudeRow]) {
              assert.isTrue(yield* isDisabled(page, row), `${row} is disabled`)
              yield* Effect.promise(() => page.locator(row).dispatchEvent('click'))
              assert.isFalse(yield* Effect.promise(() => page.locator(sheetText).isVisible()), `${row} opens no sheet`)
            }
            yield* Effect.promise(() => page.keyboard.press('Escape'))
          }
        }),
      120_000,
    )
  })
})

describe('web: Runs on with a folder: Claude Code cloud is ready and its sheet opens; Codex has no account', () => {
  it.layer(sessionWith('repo'), { excludeTestServices: true, timeout: '120 seconds' })(it => {
    it.effect(
      'Claude Code cloud is ready for the folder and opens its sheet; Codex cloud stays unavailable for lack of an account',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const shoot = shootInto({ directory: `${artifacts(yield* Path.Path)}/where-runs/after` })
          yield* invoke('plugins.enable', { id: 'cloud-sessions' })
          // One Claude account, turned on: the only Claude place that a folder with a github.com origin can be ready in.
          yield* invoke('accounts.add', { id: claudeAccount, kind: 'claude', displayName: 'Where Runs Claude' })
          yield* invoke('accounts.enable', { account: claudeAccount, verify: true })

          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* seeVisible(page, chip, 15_000)
            yield* Effect.promise(() => page.locator('#message-draft').fill(text))
            // The thread list loads its rows after the page; a picture taken while it says "Loading…" shows nothing of the page.
            if (viewport === desktop) yield* seeVisible(page, 'text=No threads yet', 15_000)
            yield* press(page, chip)
            yield* seeVisible(page, claudeRow, 15_000)
            const claudeWords = yield* textOf(page, claudeRow)
            const stored = yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('notrecode.newThread')))
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(claudeRow).getAttribute('data-cloud-state')),
              'ready',
              `Claude Code cloud is ready for the folder; the row says: ${claudeWords}; stored start: ${stored}`,
            )
            assert.include(yield* textOf(page, codexRow), noCodexAccount, 'Codex cloud names the missing account')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(codexRow).getAttribute('data-cloud-state')),
              'unavailable',
              'Codex cloud stays unavailable',
            )
            yield* shoot(page, `${viewport.name}-folder-menu.png`)
            yield* shootInto({ directory: `${artifacts(yield* Path.Path)}/where-runs-fix/after` })(page, `${viewport.name}-menu.png`)
            // The Codex row names its next step in its own enabled row under the reason: one line, and the copy word is a 44 px
            // target on a phone. Arrow keys reach it (desktop), then a real press copies the command and keeps the menu open.
            const fix = '[data-cloud-copy="codex"]'
            assert.include(yield* textOf(page, fix), 'Add a Codex account', `the Codex row shows its fix on ${viewport.name}`)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(fix).getAttribute('data-cloud-fix')),
              'notre accounts add --kind codex',
              `the Codex row copies the command it names on ${viewport.name}`,
            )
            assert.include(yield* textOf(page, fix), 'Copy command', `the Codex fix says what its button does on ${viewport.name}`)
            assert.isFalse(
              yield* Effect.promise(() => page.locator(fix).evaluate(element => element.getAttribute('aria-disabled') === 'true')),
              'the fix row is enabled, though the Codex option is not',
            )
            // The step's text may wrap to two lines inside the row (no ellipsis); the row is the target (44 px floor on a phone).
            const labelBox = yield* Effect.promise(() => page.locator(`${fix} > span:nth-child(1)`).boundingBox())
            assert.isAtMost(labelBox?.height ?? 0, 40, `the Codex fix step is at most two lines on ${viewport.name}`)
            const fixBox = yield* Effect.promise(() => page.locator(fix).boundingBox())
            assert.isAtMost(fixBox?.height ?? 0, viewport === phone ? 48 : 36, `the Codex fix row is one line tall on ${viewport.name}`)
            if (viewport === phone) assert.isAtLeast(fixBox?.height ?? 0, 44, 'the Codex fix is a 44 px touch target on a phone')

            if (viewport === desktop) {
              // Arrow keys reach the fix row: move down until it is the highlighted row (a bounded number of presses).
              let reached = false
              for (let step = 0; step < 12 && !reached; step++) {
                yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
                reached = yield* Effect.promise(() => page.locator(`${fix}[data-highlighted]`).count()).pipe(Effect.map(count => count > 0))
              }
              assert.isTrue(reached, 'an arrow key reaches the Codex fix row')
            }
            // A real press: the browser may copy, so the clipboard is granted; the row reads Copied and the text is the command.
            yield* Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write']))
            yield* Effect.promise(() => page.locator(fix).click())
            yield* seeVisible(page, codexRow, 5_000)
            yield* Effect.promise(() =>
              page.waitForFunction(sel => document.querySelector(sel)?.textContent?.includes('Copied') === true, fix, { timeout: 5_000 }),
            )
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => globalThis.navigator.clipboard.readText())),
              'notre accounts add --kind codex',
              `the clipboard holds the fix's command on ${viewport.name}`,
            )
            assert.isFalse(yield* isDisabled(page, claudeRow), 'Claude Code cloud is enabled')
            yield* press(page, claudeRow)
            // The sheet's popover is open, but its dialog box is sized 0×0 by the positioner: the sheet's content is what shows.
            yield* seeVisible(page, sheetText, 15_000)
            // Step 1 is a button; it is not pressed here, because it opens claude.ai/code in a new tab.
            yield* seeVisible(page, '#thread-cloud-popover [data-cloud-copy]', 5_000)
            // On open the message field takes the focus, not the back arrow: the first thing a person can type into.
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.activeElement?.hasAttribute('data-cloud-message') === true, undefined, { timeout: 5_000 }),
            )
            yield* shoot(page, `${viewport.name}-claude-sheet.png`)
            yield* Effect.promise(() => page.keyboard.press('Escape'))
          }
        }),
      120_000,
    )
  })
})

describe('web: Runs on with a made-up Codex account: its row needs setup, and its sheet opens', () => {
  it.layer(sessionWith('codex'), { excludeTestServices: true, timeout: '120 seconds' })(it => {
    it.effect(
      'the Codex row says the one-time setup is missing and its sheet opens; the menu is shot as needs-setup and the sheet too',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const directory = `${artifacts(yield* Path.Path)}/where-runs-fix/after`
          yield* invoke('plugins.enable', { id: 'cloud-sessions' })
          // One made-up Codex account, turned on: a folder with a github.com origin can start Codex cloud once it is set up.
          yield* invoke('accounts.add', { id: codexAccount, kind: 'codex', displayName: 'Where Runs Codex' })
          yield* invoke('accounts.enable', { account: codexAccount, verify: true })

          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* seeVisible(page, chip, 15_000)
            yield* Effect.promise(() => page.locator('#message-draft').fill(text))
            if (viewport === desktop) yield* seeVisible(page, 'text=No threads yet', 15_000)
            yield* press(page, chip)
            yield* seeVisible(page, codexRow, 15_000)
            assert.include(yield* textOf(page, codexRow), 'Set the environment and the clone once', 'the Codex row says what is missing')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(codexRow).getAttribute('data-cloud-state')),
              'ready',
              'a Codex row that needs setup is pressable, so its sheet opens',
            )
            yield* shootInto({ directory })(page, `${viewport.name}-menu-needs-setup.png`)

            yield* press(page, codexRow)
            yield* seeVisible(page, '#thread-cloud-popover >> text=Codex cloud', 15_000)
            // A neutral clone path for the picture: the folder the scratch repository is in is a machine path.
            yield* Effect.promise(() => page.locator('#thread-cloud-popover [data-cloud-clone]').fill('/home/you/dev/shop'))
            yield* shootInto({ directory })(page, `${viewport.name}-codex-sheet.png`)
            yield* Effect.promise(() => page.keyboard.press('Escape'))
          }
        }),
      120_000,
    )
  })
})
