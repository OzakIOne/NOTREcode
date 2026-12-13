import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { openSession, openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from '@notrecode/web-testing'

/**
 * Settings › Leftovers on the real app: one expired artifact, listed under its owner with Remove, asked about in the
 * confirmation step and left alone by Cancel; screenshots under `apps/web/artifacts/` (desktop and phone) with
 * `NOTRECODE_SCREENSHOTS=1`. The section is an Effect UI island (`plugins/leftovers/src/ui/leftovers.ts`): the row's own
 * Remove is the only way in, and the confirm names that one item.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([{ text: ['Nothing to run here.'] }])

/** Stores one artifact that expires in a second, so the artifacts owner lists it as a leftover once it has. */
const seedExpiredArtifact = (options: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const cli = `${import.meta.dirname}/../../cli/src/main.ts`
    const [code, stdout] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            globalThis.process.execPath,
            [cli, 'ops', 'run', 'artifacts.put', JSON.stringify({ text: 'expired export bytes\n', name: 'old-export.log', ttlSeconds: 1 })],
            {
              cwd: options.project,
              env: { HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_PROJECT: options.project },
              extendEnv: false,
              stdin: 'ignore',
            },
          ),
        )
        return yield* Effect.all([handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      }),
    )
    if (Number(code) !== 0) return yield* Effect.die(new Error(`artifacts.put exited ${Number(code)}: ${stdout}`))
    // The artifact's own expiry (one second) is the grace period the owner reads: wait until it is past.
    yield* Effect.sleep('1200 millis')
  })

describe('web: Settings › Leftovers', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists an expired artifact with its own Remove, and asks before removing that one; both viewports reach the same section',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { paths, open, pageErrors, home } = yield* openSession(script)
          const project = path.join(home, '..', 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          yield* seedExpiredArtifact({ home, project })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `leftovers-${viewport.name}-${name}.png`)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Leftovers')
            const section = '[data-settings-section="leftovers.settings"]'
            yield* seeText(page, section, '1 leftover(s)')
            yield* seeText(page, section, 'old-export.log')
            // The row whose record proves the removal is the only one that offers it.
            yield* seeAttached(page, `${section} [data-leftover] [data-leftover-action="remove"]`)
            yield* shoot('01-settings')
            yield* Effect.promise(() => page.locator(`${section} [data-leftover] [data-leftover-action="remove"]`).first().click())
            yield* seeText(page, '#page-dialog', 'Remove this leftover? This cannot be undone.')
            yield* shoot('02-confirm')
            yield* Effect.promise(() => page.locator('#page-dialog-cancel').click())
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, seeds an artifact through the CLI, then two viewports.
      90_000,
    )
  })
})
