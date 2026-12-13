import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const JsonObject = Schema.Record(Schema.String, Schema.Json)

/**
 * Settings › General names where a change goes before it is made (portability R15): "Saving to" with the person's own
 * profile, and a row whose value that profile sets says so.
 */
describe('Settings > General > Saving to', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names the active profile as the target and the layer each value comes from',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession('[]')
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
          yield* fs.writeFileString(
            path.join(home, 'profiles', 'mine.json'),
            JSON.stringify({
              format: 'notrecode.profile',
              version: 1,
              name: 'mine',
              config: { plugins: { builtin: { runs: { config: { pollIntervalMillis: 500 } } } } },
            }),
          )
          const configFile = path.join(home, 'config.json')
          const existing = (yield* fs.exists(configFile))
            ? Schema.decodeUnknownSync(Schema.fromJsonString(JsonObject))(yield* fs.readFileString(configFile))
            : {}
          yield* fs.writeFileString(configFile, JSON.stringify({ ...existing, profile: { default: 'mine' } }))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `saving-to-${viewport.name}-${name}.png`)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'General')
            yield* seeAttached(page, '[data-settings-section-panel="general"] #config-count[aria-busy="false"]')
            yield* seeText(page, '#config-save-to [data-save-to="auto"][aria-pressed="true"]', 'mine profile')
            yield* Effect.promise(() => page.locator('#config-group-runs').click())
            yield* seeText(page, '[data-setting-source="runs.pollIntervalMillis"]', 'Set in profile')
            yield* Effect.promise(() => page.locator('#config-target').scrollIntoViewIfNeeded())
            yield* shoot('01-target')
            yield* Effect.promise(() => page.locator('li[data-key="runs.pollIntervalMillis"]').scrollIntoViewIfNeeded())
            yield* shoot('02-row')
            yield* settingsTab(page, 'Plugins')
            yield* seeText(page, '#plugin-save-to [data-save-to="auto"][aria-pressed="true"]', 'mine profile')
            yield* shoot('03-plugins')
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.provide(NodeServices.layer)),
      120_000,
    )

    it.effect(
      'with no profile of your own, New profile makes one from the built-in and Saving to names it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession('[]')
          for (const [index, viewport] of viewports.entries()) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `saving-to-${viewport.name}-${name}.png`)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'General')
            yield* seeAttached(page, '[data-settings-section-panel="general"] #config-count[aria-busy="false"]')
            const name = `work${index}`
            if (index === 0) {
              yield* seeText(page, '#config-save-to [data-save-to="auto"]', 'This machine')
              yield* Effect.promise(() => page.locator('#config-new-profile').click())
              yield* Effect.promise(() => page.locator('#config-new-profile-name').fill(name))
              yield* shoot('04-new-profile')
              yield* Effect.promise(() => page.locator('#config-new-profile-create').click())
            }
            yield* seeText(page, '#config-save-to [data-save-to="auto"][aria-pressed="true"]', 'work0 profile')
            yield* Effect.promise(() => page.locator('#config-target').scrollIntoViewIfNeeded())
            yield* shoot('05-created')
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      120_000,
    )
  })
})
