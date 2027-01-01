import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect, FileSystem, Path, Schema } from 'effect'
import { notreCli, openSession, openSettings, platform, seeAttached, seeGone, seeText, seeVisible, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Accounts against the real dev app: a scratch `HOME` holding a `.codex` login, and `codex`/`claude` on
 * `PATH` that are the ai-accounts fake CLI (never a real provider CLI, which would touch the user's subscriptions).
 * Adopting the detected Codex login and adding a Claude Code account both go through the same `accounts.*` operations
 * the CLI uses.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/**
 * Executable `codex`/`claude` on `PATH`, each answering from the fake CLI fixture: `profile` keys are the profile
 * directory's basename. The adopted Codex login keeps the CLI's own profile (`CODEX_HOME`), so its key is `.codex`; an
 * added CLI account gets notrecode's own directory under the profiles root, so its key is the account id.
 */
const fakeClis = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const fixture = JSON.stringify({
      '.codex': { loggedIn: true },
      'claude-v': { loggedIn: true, fiveHour: 20, sevenDay: 40 },
      'claude-r': { loggedIn: false },
    })
    const fake = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'ai-accounts', 'test', 'fixtures', 'fake-cli.mjs')
    for (const kind of ['claude', 'codex']) {
      const file = path.join(directory, kind)
      yield* fs.writeFileString(file, `#!/bin/sh\nexec '${process.execPath}' '${fake}' --as ${kind} --fixture '${fixture}' "$@"\n`)
      yield* fs.chmod(file, 0o755)
    }
  })

/**
 * One scratch machine for both tests: a `.codex` login, the fake `codex`/`claude` on `PATH`, and what DSH signed in (owner
 * round 37: two Claude homes it points at, and a Copilot row notrecode cannot attach), every profile variable pinned under it.
 */
const scratchLogins = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-accounts-' })
  const home = path.join(scratch, 'home')
  const shims = path.join(scratch, 'bin')
  yield* fs.makeDirectory(path.join(home, '.codex'), { recursive: true })
  yield* fakeClis(shims)
  // What DSH signed in (owner round 37): two Claude homes it points at, and a Copilot row notrecode cannot attach.
  const dshStore = path.join(home, '.dsh', 'plugins', 'ai-accounts')
  for (const name of ['claude-v', 'claude-r']) yield* fs.makeDirectory(path.join(dshStore, 'homes', name), { recursive: true })
  yield* fs.writeFileString(
    path.join(dshStore, 'accounts.json'),
    JSON.stringify({
      accounts: [
        {
          instanceId: 'claude_work_c956f3cb410d4f93a9ea563e5c29c236',
          kind: 'claude',
          displayName: 'Claude V',
          enabled: true,
          homePath: path.join(dshStore, 'homes', 'claude-v'),
        },
        {
          instanceId: 'claude_work_9388d421aedf426ba60f5967e741c56b',
          kind: 'claude',
          displayName: 'Claude R',
          enabled: true,
          homePath: path.join(dshStore, 'homes', 'claude-r'),
        },
        { instanceId: 'github-copilot_work', kind: 'github-copilot', displayName: 'GitHub Copilot 1', enabled: true },
      ],
    }),
  )

  return {
    env: {
      HOME: home,
      DSH_HOME: path.join(home, '.dsh'),
      PATH: `${shims}:${process.env.PATH ?? ''}`,
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      COPILOT_HOME: path.join(home, '.copilot'),
      VIBE_HOME: path.join(home, '.vibe'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
    },
  }
})

describe('Settings › Accounts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'adds the detected Codex login from the found checklist, checks it again from its card, and adds an account through DSH’s dialog',
      () =>
        Effect.gen(function* () {
          const { env } = yield* scratchLogins
          const { paths, open, pageErrors, home } = yield* openSession('[]', { env })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Accounts')
            // Once added on the first viewport, the accounts keep their state for the second, and nothing is left to find.
            yield* Effect.promise(() => page.locator('#accounts-add-found, #accounts [data-account-card="codex-default"]').first().waitFor())
            const adopt = yield* Effect.promise(() => page.locator('#accounts-add-found').count())
            if (adopt > 0) {
              // The login found on this machine and what DSH signed in are one checklist; nothing is added until it is pressed.
              yield* seeAttached(page, '#accounts [data-found="login:codex"]')
              yield* seeAttached(page, '#accounts [data-found="dsh:claude_work_c956f3cb410d4f93a9ea563e5c29c236"]')
              yield* seeText(page, '#accounts-add-found', 'Add 3 accounts')
              yield* paths.shoot(page, `accounts-${viewport.name}-01-detected.png`)
              // The checklist exists only before the first press, so its phone capture is the same page at 390 px.
              if (viewport.touch !== true) {
                yield* Effect.promise(() => page.setViewportSize({ width: 390, height: 844 }))
                yield* settingsTab(page, 'Accounts')
                yield* seeAttached(page, '#accounts-add-found')
                yield* paths.shoot(page, 'accounts-phone-01-detected.png')
                yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
              }
              yield* Effect.promise(() => page.locator('#accounts-add-found').click())
            }
            yield* seeAttached(page, '#accounts [data-account-card="codex-default"][data-health="healthy"]')
            // The imported Claude account was checked once: its card reads its state, not "Not checked yet". An import names
            // the account for its row's name (`claude-v` for "Claude V"), not for the DSH route id.
            yield* seeAttached(page, '#accounts [data-provider-group="Claude"] [data-account-card="claude-v"][data-health="healthy"]')
            yield* paths.shoot(page, `accounts-${viewport.name}-02-signed-in.png`)

            // A reading the CLI reported (its rate-limit windows), so the card and its details draw the windows the
            // AI accounts panel draws.
            const now = yield* Clock.currentTimeMillis
            yield* notreCli(home, [
              'ops',
              'run',
              'accounts.observeRateLimits',
              JSON.stringify({
                account: 'codex-default',
                windows: [
                  { id: 'five_hour', usedPercent: 35, resetsAt: now + 3 * 3_600_000, status: 'allowed' },
                  { id: 'seven_day', usedPercent: 90, resetsAt: now + 75 * 3_600_000, status: 'allowed' },
                ],
              }),
            ])

            // Keyboard only: the card's Details opens its usage and Check again, and Enter asks for the status again.
            yield* Effect.promise(() => page.locator('#accounts-details-codex-default').click())
            yield* Effect.promise(() => page.locator('#accounts-check-codex-default').focus())
            yield* Effect.promise(() => page.keyboard.press('Enter'))
            yield* seeAttached(page, '#accounts [data-account-card="codex-default"][data-health="healthy"]')
            yield* seeText(page, '#accounts [data-account-details="codex-default"]', 'left')
            yield* paths.shoot(page, `accounts-${viewport.name}-02b-usage.png`)

            // Add an account opens the AI accounts panel's own dialog (DSH's provider grid), not a second form.
            yield* Effect.promise(() => page.locator('#accounts-add').click())
            yield* seeAttached(page, '[data-add-account-dialog] [data-add-provider="claude"]')
            yield* paths.shoot(page, `accounts-${viewport.name}-03-claude.png`)
            yield* Effect.promise(() => page.locator('[data-add-account-dialog] [data-add-cancel]').click())

            // 390 px: the Settings column still fits the phone.
            const width = yield* Effect.promise(() => page.locator('#accounts').evaluate(element => element.getBoundingClientRect().width))
            assert.isAtMost(width, viewport.width)
            // PP4: usage, models and settings per account live in the AI accounts panel; Settings links to it.
            yield* seeVisible(page, '[role="dialog"] [data-settings-expanded]')
            yield* Effect.promise(() => page.locator('#accounts').getByRole('button', { name: 'Open AI accounts', exact: true }).click())
            yield* seeGone(page, '[role="dialog"] [data-settings-expanded]')
            yield* seeVisible(page, '[data-ai-accounts-panel]')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, and two viewports.
      90_000,
    )

    it.effect(
      'the setup page: the found checklist, the accounts as cards, one action for the plugins',
      () =>
        Effect.gen(function* () {
          const { env } = yield* scratchLogins
          // The agent runtimes are on: an imported Claude account and the Codex login are starts only once their agents load.
          const { home, paths, openAt, pageErrors } = yield* openSession('[]', { env: { ...env, NOTRECODE_WEB_ENABLE: 'agent-runtimes' } })
          // Nine accounts, as a person with several subscriptions has: enough rows that the step body has to scroll and a
          // page-level scroll would hide the footer (owner round 84).
          yield* Effect.forEach(
            Array.from({ length: 9 }, (_, index) => index + 1),
            account => notreCli(home, ['accounts', 'add', '--kind', 'claude', '--display-name', `Work account ${account}`]),
            { concurrency: 1 },
          )
          // One API-key account (a reference only; nothing is called through it): with a real provider beside the scripted
          // demo, the subscriptions are the person's choice again, as on the owner's install with its imported keys.
          const fs = yield* FileSystem.FileSystem
          const config = `${home}/config.json`
          const current = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))(yield* fs.readFileString(config))
          const plugins = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(current['plugins'] ?? {})
          const builtin = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(plugins['builtin'] ?? {})
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              ...current,
              plugins: {
                ...plugins,
                builtin: { ...builtin, models: { config: { accounts: [{ id: 'deepseek', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY' }] } } },
              },
            }),
          )
          for (const viewport of viewports) {
            const accounts = yield* openAt(viewport, '/?setup=accounts')
            yield* seeAttached(accounts, '#setup-page [data-inline-accounts="setup"] #setup-accounts')
            yield* Effect.promise(() => accounts.locator('#setup-accounts-add-found, #setup-accounts [data-account-card="codex-default"]').first().waitFor())
            if ((yield* Effect.promise(() => accounts.locator('#setup-accounts-add-found').count())) > 0) {
              yield* paths.shoot(accounts, `setup-page/setup-${viewport.name}-03-accounts.png`)
              yield* Effect.promise(() => accounts.locator('#setup-accounts-add-found').click())
            }
            yield* seeAttached(accounts, '#setup-accounts [data-provider-group="Claude"] [data-account-card][data-health="healthy"]')
            // Nine rows are drawn before the footer is measured: the account list is what makes the body long.
            yield* Effect.promise(() => accounts.locator('#setup-accounts [data-account-card]').nth(8).waitFor({ state: 'attached', timeout: 15_000 }))
            // The capture reads the step from its own start, not from wherever the add press left the scroller.
            const topAt = yield* Effect.promise(() =>
              accounts.locator('#setup-step').evaluate(async element => {
                element.scrollTo({ top: 0 })
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                return element.scrollTop
              }),
            )
            assert.strictEqual(topAt, 0, 'the step body starts at its first row')
            yield* paths.shoot(accounts, `setup-page/setup-${viewport.name}-03b-accounts-added.png`)
            // The footer is in the viewport without scrolling, whatever the account list costs above it (owner round 84).
            const footer = yield* Effect.promise(() =>
              accounts.locator('#setup-continue').evaluate(element => {
                const box = element.getBoundingClientRect()
                const scroller = document.querySelector('#setup-step')
                return {
                  bottom: box.bottom,
                  top: box.top,
                  viewport: globalThis.innerHeight,
                  scroll: globalThis.scrollY,
                  pageScrolls: document.documentElement.scrollHeight > globalThis.innerHeight + 1,
                  stepScrolls: scroller !== null && scroller.scrollHeight > scroller.clientHeight,
                }
              }),
            )
            assert.isAtLeast(footer.top, 0, 'the footer starts inside the viewport')
            assert.isAtMost(footer.bottom, footer.viewport, 'the footer ends inside the viewport, with no scrolling')
            assert.strictEqual(footer.scroll, 0, 'the page itself never scrolled')
            assert.isFalse(footer.pageScrolls, 'the page never scrolls: the step body does')
            assert.isTrue(footer.stepScrolls, 'the account list is taller than the step body it scrolls in')
            yield* Effect.promise(() => accounts.close())

            // The recommended plugins: checkboxes, and one primary button that enables the ticked ones and moves on.
            const plugins = yield* openAt(viewport, '/?setup=plugins')
            yield* seeAttached(plugins, '#setup-page [data-setup-primary]')
            // Nothing is ticked until the person picks (council 2026-12-06); Skip keeps them off.
            assert.strictEqual(yield* Effect.promise(() => plugins.locator('#setup-continue').innerText()), 'Enable plugins and continue')
            yield* Effect.promise(() => plugins.locator('#setup-page input[type="checkbox"]').first().check())
            yield* seeText(plugins, '#setup-continue', 'Enable 1 plugin and continue')
            yield* paths.shoot(plugins, `setup-page/setup-${viewport.name}-05-plugins.png`)
            yield* Effect.promise(() => plugins.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, nine CLI account writes, two viewports and three screens each.
      240_000,
    )
  })
})
