import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { chromium, type Page } from '@playwright/test'
import { Deferred, Effect, FileSystem, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const screenshots = globalThis.process?.env['NOTRECODE_SCREENSHOTS'] === '1'
const artifacts = `${import.meta.dirname}/../artifacts`
const repo = `${import.meta.dirname}/../..`

const shoot = (page: Page, name: string) =>
  screenshots ? Effect.promise(() => page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: false, animations: 'disabled' })) : Effect.void

/** `node docs/src/serve.ts --port 0` over the built site (built first when missing), killed with the scope. */
const servingDocs = Effect.gen(function* () {
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(
    ChildProcess.make(host.execPath, [`${repo}/docs/src/serve.ts`, '--port', '0'], { stdin: 'ignore', env: { NOTRECODE_OPEN: '0' }, extendEnv: true }),
  )
  yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
  const url = yield* Deferred.make<string>()
  yield* Effect.forkScoped(
    child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(line => {
        const address = /^docs: (http:\/\/\S+)/u.exec(line)?.[1]
        return address === undefined ? Effect.void : Deferred.succeed(url, address)
      }),
    ),
  )
  return yield* Effect.raceFirst(
    Deferred.await(url),
    Effect.flatMap(child.exitCode, code => Effect.die(new Error(`serve.ts exited ${code} before printing a URL`))),
  )
})

/** `mao <args>` on a fresh, empty installation: what the builder's strings preview there. */
const maoOnScratch = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-builder-' })
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [`${repo}/apps/cli/src/main.ts`, ...args], {
          cwd: home,
          stdin: 'ignore',
          env: { NOTRECODE_HOME: home, HOME: home, NO_COLOR: '1' },
          extendEnv: false,
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      return { code: yield* handle.exitCode, output: `${stdout}${stderr}` }
    }),
  )

const browserSession = Effect.acquireRelease(
  Effect.promise(() => chromium.launch()),
  browser => Effect.promise(() => browser.close()),
)

const viewports = [
  { name: 'desktop', viewport: { width: 1280, height: 860 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
] as const

describe('docs site', () => {
  // Builds the site when docs/site/dist is missing (mao boots + astro build: tens of seconds), then drives Chromium over
  // two viewports and boots `mao` once more for the import preview.
  it.live(
    'serves the catalog and the builder; the builder string previews the same changes in the real mao',
    () =>
      Effect.gen(function* () {
        const base = yield* servingDocs
        const browser = yield* browserSession
        let share = ''
        let profileShare = ''
        for (const each of viewports) {
          const context = yield* Effect.promise(() => browser.newContext({ viewport: each.viewport }))
          const page = yield* Effect.promise(() => context.newPage())
          const errors: Array<string> = []
          page.on('pageerror', error => errors.push(error.message))

          yield* Effect.promise(() => page.goto(`${base}/catalog/`))
          assert.match(yield* Effect.promise(() => page.title()), /Plugin catalog/u)
          assert.isAtLeast(yield* Effect.promise(() => page.locator('main table a[href^="/catalog/"]').count()), 40)
          yield* shoot(page, `${each.name}-catalog-01-index`)

          yield* Effect.promise(() => page.goto(`${base}/catalog/goals/`))
          yield* Effect.promise(() => page.locator('h2#use-cases').waitFor())
          assert.isAtLeast(yield* Effect.promise(() => page.locator('.mao-shots img').count()), 1)
          assert.isAtLeast(yield* Effect.promise(() => page.locator('.expressive-code').count()), 1)
          yield* shoot(page, `${each.name}-catalog-02-goals`)
          yield* Effect.promise(() => page.locator('h2#cli-recordings').scrollIntoViewIfNeeded())
          yield* shoot(page, `${each.name}-catalog-03-recording`)

          yield* Effect.promise(() => page.goto(`${base}/builder/`))
          yield* Effect.promise(() => page.locator('#mao-builder[data-ready="true"] [data-output="empty"]').waitFor())
          yield* shoot(page, `${each.name}-builder-01-defaults`)
          yield* Effect.promise(() => page.locator('[data-toggle="backlog"]').check())
          yield* Effect.promise(() => page.locator('[data-toggle="tracing"]').check())
          yield* Effect.promise(() => page.locator('[data-plugin="goals"] .mao-settings > summary').click())
          yield* Effect.promise(() => page.locator('[data-setting="goals.defaultMaxRounds"] input').fill('40'))
          yield* Effect.promise(() => page.locator('[data-setting="goals.defaultMaxRounds"] input').press('Enter'))
          yield* Effect.promise(() => page.locator('[data-output="diff"] li', { hasText: 'goals.defaultMaxRounds' }).waitFor())
          const diff = yield* Effect.promise(() => page.locator('[data-output="diff"] li').allTextContents())
          assert.sameMembers(diff, ['+ backlog on (default off)', '+ tracing on (default off)', '~ goals.defaultMaxRounds: plugin default → 40'])
          // The fragment carries the choice: a reload restores it.
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('[data-output="diff"] li', { hasText: 'goals.defaultMaxRounds' }).waitFor())
          share = (yield* Effect.promise(() => page.locator('[data-output="share"]').textContent())) ?? ''
          profileShare = (yield* Effect.promise(() => page.locator('[data-output="profile-share"]').textContent())) ?? ''
          const profile = (yield* Effect.promise(() => page.locator('[data-output="profile"]').textContent())) ?? ''
          assert.include(profile, '"format": "maocode.profile"')
          yield* shoot(page, `${each.name}-builder-02-changes`)
          const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
          assert.strictEqual(overflow, 0, 'the builder never scrolls sideways')
          assert.deepStrictEqual(errors, [])
          yield* Effect.promise(() => context.close())
        }

        const match = /mao config import '(mao1\.[A-Za-z0-9_-]+)'/u.exec(share)
        assert.isDefined(match?.[1], share)
        const preview = yield* maoOnScratch(['config', 'import', match?.[1] ?? ''])
        assert.strictEqual(preview.code, 0, preview.output)
        assert.match(preview.output, /set\s+backlog\.enabled = true/u)
        assert.match(preview.output, /set\s+tracing\.enabled = true/u)
        assert.match(preview.output, /set\s+goals\.defaultMaxRounds = 40/u)
        assert.match(preview.output, /3 changes would apply/u)
        const profile = /mao profiles import '(maoprofile1\.[A-Za-z0-9_-]+)'/u.exec(profileShare)?.[1]
        assert.isDefined(profile, profileShare)
        const profilePreview = yield* maoOnScratch(['profiles', 'import', profile ?? '', '--json'])
        assert.strictEqual(profilePreview.code, 0, profilePreview.output)
        assert.include(profilePreview.output, '"name": "my-setup"')
        assert.include(profilePreview.output, '"applied": false')
        for (const key of ['backlog.enabled', 'tracing.enabled', 'goals.defaultMaxRounds']) assert.include(profilePreview.output, `"key": "${key}"`)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    240_000,
  )
})
