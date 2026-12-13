import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, notreCli, openSession, openSettings, platform, press, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const phone = (viewport: Viewport) => viewport.width < 640

const script = JSON.stringify([
  { text: ['Traced.'], usage: { inputTokens: 120, outputTokens: 8 } },
  { text: ['Traced.'], usage: { inputTokens: 120, outputTokens: 8 } },
])

describe('web: traces', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Settings › Traces appears once tracing is on, lists the traced turn, opens its span waterfall and inspects its run',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession(script)
          // Off by default: tracing's section exists, and a turn records spans, only once the plugin is on.
          yield* notreCli(home, ['plugins', 'enable', 'tracing'])
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `traces-${viewport.name}-${name}.png`)
            const openTraces = Effect.gen(function* () {
              yield* openSettings(page, viewport)
              yield* settingsTab(page, 'Traces')
              yield* seeAttached(page, '#traces')
            })

            if (!phone(viewport)) {
              yield* openTraces
              yield* seeAttached(page, '#traces')
              yield* shoot('01-on')
              yield* press(page, '#traces', 'Escape')
            }

            yield* fill(page, '#message-draft', `Trace this turn (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Traced.')

            yield* openTraces
            // Spans are written by a background fiber after the call ends: refresh until the turn's trace is stored.
            // The list is the newest 50 traces and every page read is one, so the run's row is read and opened as soon as it
            // shows, before a later refresh pushes it out.
            const row = page.locator('#traces-list button:not([data-run=""])').first()
            const runId = yield* Effect.promise(async () => {
              for (let attempt = 0; attempt < 20; attempt++) {
                await page.getByRole('button', { name: 'Refresh', exact: true }).click()
                const found = await row.getAttribute('data-run', { timeout: 500 }).catch(() => null)
                if (found !== null && found !== '') {
                  await row.click({ timeout: 2_000 })
                  return found
                }
              }
              throw new Error('no stored trace of a run after 20 refreshes')
            })
            yield* shoot('02-opened')
            yield* seeText(page, '#trace-spans', 'op models.invoke')
            yield* seeText(page, '#trace-spans', 'op usage.record')
            yield* shoot('03-waterfall')

            // The trace names its run: one click inspects it, no id to copy.
            assert.isNotEmpty(runId)
            yield* Effect.promise(() => page.locator('#trace-inspect-run').click())
            yield* seeText(page, '#run-inspection', 'agent.turn · completed')
            yield* seeText(page, '#inspection-timeline', 'step:1:model')
            yield* seeText(page, '#inspection-usage', 'scripted')
            yield* shoot('04-inspector')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports with a turn each.
      90_000,
    )
  })
})
