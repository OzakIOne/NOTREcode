import { assert, describe, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { platform } from './dev-session.ts'
import { mintOwnerLink, servedBundle, startServe } from './served-app.ts'

/**
 * A file reference's card offers Show in Finder (owner 2026-12-04: "for now just show in finder"), on the owner's own
 * `mao serve` page at a loopback address: a click on the reference pins its card and puts the keyboard on the button.
 * The button is not pressed here, since it opens a real file manager window; `fs.reveal`'s refusals are proven in
 * `plugins/tools-core/test/reveal.test.ts`. `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/load-r13/<viewport>-05-file-card.png`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

const spawnMao = (options: { readonly bundle: string; readonly home: string; readonly cwd: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [options.bundle, ...options.args], {
            cwd: options.cwd,
            env: { HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_OPEN: '0' },
            extendEnv: false,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          }),
        )
        const [stdout, stderr, exit] = yield* Effect.all(
          [child.stdout.pipe(Stream.decodeText, Stream.mkString), child.stderr.pipe(Stream.decodeText, Stream.mkString), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (Number(exit) !== 0) return yield* Effect.die(new Error(`mao ${options.args.join(' ')} exited ${exit}: ${stderr}`))
        return stdout
      }),
    )
  })

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts', 'load-r13')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* Effect.promise(() => page.screenshot({ path: path.join(directory, name), animations: 'disabled' }))
  })

describe('web: a file reference shows its file in Finder', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'its card offers Show in Finder on the server’s own machine, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-file-reveal-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, path.join(project, 'docs')]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(path.join(project, 'docs', 'notes.md'), '# Notes\n')
          const bundle = path.join(yield* servedBundle, 'mao.mjs')
          const serve = yield* Effect.acquireRelease(startServe({ bundle, home, cwd: project, env: {} }), ({ child }) => child.kill().pipe(Effect.ignore))
          const created = yield* spawnMao({ bundle, home, cwd: project, args: ['threads', 'new', 'Notes'] })
          const threadId = created.split('\n')[0]?.trim() ?? ''
          yield* spawnMao({ bundle, home, cwd: project, args: ['threads', 'send', threadId, 'Tidy @file:docs/notes.md please.'] })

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
                hasTouch: viewport.touch,
                isMobile: viewport.touch,
              }),
            )
            page.on('pageerror', error => pageErrors.push(error.message))
            yield* Effect.promise(async () => {
              await page.goto(await Effect.runPromise(mintOwnerLink({ url: serve.url, home }).pipe(Effect.provide(platform))))
              await page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 30_000 })
              if (viewport.touch) await page.locator('[data-wb-switch]', { hasText: /^Threads$/u }).click()
              await page.locator('#threads li[data-thread]', { hasText: 'Notes' }).first().click()
              const chip = page.locator('#messages [data-mention-chip="file"]', { hasText: 'notes.md' })
              await chip.click()
              const button = page.locator('[data-part="mention-card"] [data-card-command="page.toolscore.reveal"]')
              await button.waitFor({ timeout: 15_000 })
              // The page's system names it: Finder on a Mac, the folder elsewhere.
              const words = await button.textContent()
              assert.strictEqual(words, process.platform === 'darwin' ? 'Show in Finder' : 'Show in folder')
              assert.isTrue(await button.evaluate(element => element === document.activeElement), 'the keyboard lands on Show in Finder')
              assert.include(await page.locator('[data-part="mention-card"]').innerText(), 'docs/notes.md')
            })
            yield* shoot(page, `${viewport.name}-05-file-card.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one served bundle (shared per run), a `mao serve`, two CLI commands and two pages.
      180_000,
    )
  })
})
