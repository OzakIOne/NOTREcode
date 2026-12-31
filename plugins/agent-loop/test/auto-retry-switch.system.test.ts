import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, platform, seeVisible, shootInto } from '@notrecode/web-plugin/testing'

/**
 * The auto-retry chip in Chromium: a switch on the meter line of a wide page, on by default, off once pressed and written
 * to the thread, so a reload finds it off. Screenshots under `plugins/agent-loop/artifacts/auto-retry/` with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const Created = Schema.Struct({ id: Schema.String })
const toggle = '[data-part="meter-line"] [data-quota-toggle][role="switch"]'

describe('web: the auto-retry switch', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the meter without the quota setting and lets the user turn retry off once available',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.join(import.meta.dirname, '..', 'artifacts', 'auto-retry') })
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'auto-retry-switch-' })
          const session = yield* openSession(JSON.stringify([{ text: ['Answered.'] }]), { devArgs: ['--project', project], env: { NOTRECODE_WEB_OWNER: '1' } })
          const { id } = yield* Schema.decodeUnknownEffect(Created)(yield* session.invoke('threads.create', { title: 'Port the settings page' }))
          const page = yield* session.openAt({ name: 'desktop', width: 1280, height: 800 }, `/?view=thread&thread=${encodeURIComponent(id)}`)

          // The meter shell exists before the report arrives: wait for an actual percentage. At 1280 the context column
          // leaves the composer under its compact width, where the ring folds into ⋯ by design (`foldedEndSeat`), so the
          // report is read from the ring as attached, not as visible.
          yield* Effect.promise(() =>
            page.locator('[data-context-meter][data-percent]:not([data-percent=""])').first().waitFor({ state: 'attached', timeout: 30_000 }),
          )
          // Without the setting the switch stays out instead of drawing as off.
          assert.strictEqual(yield* Effect.promise(() => page.locator(toggle).count()), 0)
          for (const plugin of ['ai-accounts', 'agent-runtimes']) yield* session.invoke('plugins.enable', { id: plugin })
          yield* Effect.promise(() => page.reload())
          yield* seeVisible(page, `${toggle}[aria-checked="true"]`, 30_000)
          // The switch alone says on: the chip around it keeps no tint of its own.
          const chipFill = yield* Effect.promise(() => page.locator(toggle).evaluate(el => getComputedStyle(el).backgroundColor))
          assert.strictEqual(chipFill, 'rgba(0, 0, 0, 0)', 'an on chip is not tinted')
          yield* shoot(page, 'switch-on.png')
          yield* Effect.promise(() => page.locator(toggle).click())
          yield* seeVisible(page, `${toggle}[aria-checked="false"]`, 10_000)
          yield* shoot(page, 'switch-off.png')
          yield* Effect.promise(() => page.reload())
          yield* seeVisible(page, `${toggle}[aria-checked="false"]`, 30_000)
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      60_000,
    )
  })
})
