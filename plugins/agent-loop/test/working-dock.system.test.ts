import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { fill, notreCli, openSession, platform, press, seeText, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * Owner 2026-12-29: the Working section was "moche niveau ui et ux". It lived in Status, behind the thread's line: the line
 * said "Working for 3s", a press opened a second, near-identical Working row over the end of the messages, and its steps
 * hid more of them. The Working card now stands in the flow above the composer while the turn works: nothing opens to
 * read it, the timeline does not say the turn again, and unfolded it pushes the messages up instead of covering them.
 *
 * Screenshots under `plugins/agent-loop/artifacts/working-dock/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
] as const

const card = '[data-part="composer-dock"] [data-part="working-items"] [data-part="working"]'

describe('web: the Working card stands above the composer', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows the turn at work above the composer, once, without opening anything over the messages',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-working-dock-' })
          const gate = path.join(gates, 'open')
          yield* Effect.addFinalizer(() => Effect.ignore(fs.writeFileString(gate, '')))
          const script = JSON.stringify([
            { match: 'Dock it', toolCalls: [{ id: 'quick', name: 'shell_run', params: { command: 'true' } }] },
            {
              match: 'Dock it',
              toolCalls: [{ id: 'held', name: 'shell_run', params: { command: `while [ ! -e ${gate} ] && [ -d ${gates} ]; do sleep 0.05; done` } }],
            },
            { match: 'Dock it', text: ['Docked.'] },
          ])
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'working-dock'), { recursive: true })
          const { open, paths, pageErrors, home } = yield* openSession(script, {
            devArgs: ['--project', project],
            artifacts: path.join(project, 'artifacts'),
          })
          for (const args of [
            ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['shell.run'] }])],
            ['config', 'set', 'approvals.mode', 'full-access'],
            ['config', 'set', 'tools.shellDetachAfterMs', '0'],
          ])
            yield* notreCli(home, args)
          const page = yield* open(viewports[0])
          yield* fill(page, '#message-draft', 'Dock it')
          yield* press(page, '#message-draft', 'Enter')
          yield* Effect.promise(() =>
            page.locator('#messages [data-part="calls-head"][data-status="running"]', { hasText: 'while' }).waitFor({ timeout: 60_000 }),
          )

          for (const viewport of viewports) {
            yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
            yield* seeVisible(page, `${card} [data-part="working-detail"]`, 30_000)
            yield* Effect.promise(() => page.locator(`${card} [data-part="working-detail"]`, { hasText: 'while' }).waitFor({ timeout: 30_000 }))
            const folded = yield* Effect.promise(() =>
              page.evaluate(selector => {
                const shown = (element: Element | null) => element?.checkVisibility({ visibilityProperty: true }) === true
                const working = document.querySelector(selector)
                const scroller = document.querySelector('[id$="thread-scroll"]')
                return {
                  status: document.querySelector('[data-part="thread-status"][data-open]') !== null,
                  scrim: shown(document.querySelector('[data-part="thread-status-scrim"]')),
                  cards: [...document.querySelectorAll('[data-part="working-items"] [data-part="working"]')].filter(shown).length,
                  turnWords: [...document.querySelectorAll('#messages [data-part="line-working"]')].filter(shown).length,
                  over: (scroller?.getBoundingClientRect().bottom ?? 0) - (working?.getBoundingClientRect().top ?? 0),
                }
              }, card),
            )
            assert.isFalse(folded.status, `${viewport.name}: Status stays closed`)
            assert.isFalse(folded.scrim, `${viewport.name}: no sheet lies over the messages`)
            assert.strictEqual(folded.cards, 1, `${viewport.name}: one Working card`)
            assert.strictEqual(folded.turnWords, 0, `${viewport.name}: the timeline does not say the turn again`)
            assert.isAtMost(folded.over, 1, `${viewport.name}: the card sits under the messages, not over them`)
            yield* paths.shoot(page, `working-dock/${viewport.name}-01-working.png`)

            // Unfolded: the running step shows, the finished one waits under its count, and the card still covers nothing.
            const toggle = page.locator(`${card} [data-part="working-toggle"]`)
            if ((yield* Effect.promise(() => toggle.getAttribute('aria-expanded'))) === 'false') yield* Effect.promise(() => toggle.click())
            yield* Effect.promise(() => page.locator(`${card} [data-step][data-status="running"]`).waitFor())
            const finished = page.locator(`${card} [data-part="working-finished"]`)
            if ((yield* Effect.promise(() => finished.getAttribute('aria-expanded'))) === 'true') yield* Effect.promise(() => finished.click())
            assert.strictEqual(yield* Effect.promise(() => page.locator(`${card} [data-step][data-status="done"]`).count()), 0, 'finished steps wait folded')
            const unfolded = yield* Effect.promise(() =>
              page.evaluate(selector => {
                const working = document.querySelector(selector)
                const scroller = document.querySelector('[id$="thread-scroll"]')
                return (scroller?.getBoundingClientRect().bottom ?? 0) - (working?.getBoundingClientRect().top ?? 0)
              }, card),
            )
            assert.isAtMost(unfolded, 1, `${viewport.name}: unfolded, the card pushes the messages up`)
            yield* Effect.promise(() => finished.click())
            yield* Effect.promise(() => page.locator(`${card} [data-step][data-status="done"]`).waitFor())
            yield* paths.shoot(page, `working-dock/${viewport.name}-02-unfolded.png`)
            yield* Effect.promise(() => toggle.click())
          }

          yield* fs.writeFileString(gate, '')
          yield* seeText(page, '#messages', 'Docked.')
          yield* Effect.promise(() => page.locator(card).waitFor({ state: 'detached', timeout: 30_000 }))
          yield* Effect.promise(() => page.locator('#messages [data-part="fold"]', { hasText: 'Worked for' }).waitFor())
          yield* paths.shoot(page, 'working-dock/phone-03-done.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})
