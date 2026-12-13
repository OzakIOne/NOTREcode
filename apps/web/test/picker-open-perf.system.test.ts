import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { notreCli, openSession, platform, seeAttached, seeGone, type Viewport } from './dev-session.ts'

/**
 * Opening the composer's model picker never freezes the page (owner round 13, r13-img4). A Playwright trace of the
 * open with 304 rows found no long task past 58 ms even at a 6× CPU slowdown; what read as a freeze was every open
 * wiping the catalog and showing an empty "Loading…" list until `agents.list { includeModels }` had asked each CLI
 * profile again. This keeps the behaviour: 300 models open and the keys and pointer move through them, and a reopened
 * picker lists the last catalog at once instead of the empty list. The long-task claim (none over 200 ms) is
 * `verification/bench/picker-open/`.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900 }

/**
 * A `copilot` on PATH: the picker lists only the CLIs this machine has (`agents.list` marks the others unavailable), so a
 * host without Copilot installed would otherwise show none of the 300 rows. Opening the picker never runs it.
 */
const copilotOnPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-picker-bin-' })
  yield* fs.writeFileString(path.join(bin, 'copilot'), '#!/bin/sh\nexit 0\n')
  yield* fs.chmod(path.join(bin, 'copilot'), 0o755)

  return `${bin}:${globalThis.process.env.PATH ?? ''}`
})

describe('web: opening the model picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens 300 models, and a reopen lists the last catalog at once',
      () =>
        Effect.gen(function* () {
          const { open, home, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]), { env: { PATH: yield* copilotOnPath } })
          // A Copilot profile whose configured catalog lists 300 ids: no CLI runs, the rows come from the setting.
          const models = Array.from({ length: 300 }, (_, index) => `model-${String(index).padStart(3, '0')}`)
          yield* notreCli(home, ['config', 'set', 'ai-accounts.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'agent-runtimes.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'ai-accounts.cli', JSON.stringify({ copilot: { binary: '/nonexistent/copilot', models } })])
          yield* notreCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'copilot-1', kind: 'copilot' })])
          const page = yield* open(desktop)

          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* seeAttached(page, '#model-picker')
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          for (let step = 0; step < 10; step += 1) yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          for (let index = 0; index < 10; index += 1) yield* Effect.promise(() => page.locator('#picker-list [data-value]').nth(index).hover())
          yield* paths.shoot(page, 'accounts-r13/picker-300-models-desktop.png')

          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeGone(page, '#model-picker')
          // From the reopen on: did the empty list ever show?
          yield* Effect.promise(() =>
            page.evaluate(() => {
              new MutationObserver(() => {
                if (document.querySelector('#picker-empty') !== null) document.body.dataset['emptyShown'] = 'true'
              }).observe(document.body, { subtree: true, childList: true })
            }),
          )
          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          assert.isUndefined(
            yield* Effect.promise(() => page.evaluate(() => document.body.dataset['emptyShown'])),
            'a reopen shows the last rows, never an empty Loading list',
          )
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and four CLI config writes.
      120_000,
    )
  })
})
