import { assert, describe, it } from '@effect/vitest'
import { bothViewports, fill, openPanel, openSession, platform, seeAttached, seeText, shootInto } from '@notrecode/web-testing'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The rebuilt Policies panel on the real dev app, at 1280 and 390 px (panel audit 2026-12-05, row 6;
 * `docs/research/policies-workspaces-2026-12-05.md`), seeded with saved rules from the CLI on this session's home.
 *
 * What the browser proves: each rule reads as a condition in words with its action; the tester has no id or JSON text
 * field — the operation is picked from the installation's list, its input asked by the palette's form (the thread from
 * a picker), and Check names the deciding rule and marks its row.
 *
 * Evidence: `plugins/policies/artifacts/`, refreshed with `NOTRECODE_SCREENSHOTS=1`.
 */

const cli = `${import.meta.dirname}/../../cli/src/main.ts`

/** One CLI call on this session's home, its stdout; a nonzero exit fails the test with what it printed. */
const notre = (options: { readonly home: string; readonly cwd: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [code, stdout, stderr] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cli, ...options.args], {
            cwd: options.cwd,
            env: { HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_PROJECT: options.cwd, NOTRECODE_OPEN: '0' },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        return yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )
      }),
    )
    if (Number(code) !== 0) return yield* Effect.die(new Error(`notre ${options.args.join(' ')} exited ${Number(code)}: ${stderr}`))

    return stdout
  })

/** Three saved rules (two the tester never hits, one it does), and a thread for the form's thread picker to offer. */
const seed = (options: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const at = { home: options.home, cwd: options.project }
    yield* notre({ ...at, args: ['threads', 'new', 'Fix the login redirect'] })
    // Policies ship off by default: the running server picks the change up as any `notre plugins enable` does.
    yield* notre({ ...at, args: ['plugins', 'enable', 'policies'] })
    yield* notre({
      ...at,
      args: ['policies', 'save', 'no force push', '--tool', 'shell.*', '--match', 'push.*--force', '--reason', 'Rewrites shared history.'],
    })
    yield* notre({ ...at, args: ['policies', 'save', 'no deploys', '--tool', 'deploy.*', '--reason', 'Production is deployed by a person.'] })
    yield* notre({
      ...at,
      args: ['policies', 'save', 'no WIP titles', '--tool', 'threads.rename', '--match', 'WIP', '--reason', 'A title says what the thread did.'],
    })
  })

const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

describe('web: the Policies panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'reads each rule as a condition, and tests a picked operation with the palette form',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, pageErrors, home } = yield* openSession('[]')
          const project = path.join(home, '..', 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          yield* seed({ home, project })
          const root = path.resolve(import.meta.dirname, '..', '..', '..')
          const policiesShot = shootInto({ directory: path.join(root, 'plugins', 'policies', 'artifacts') })

          for (const viewport of bothViewports) {
            const page = yield* open(viewport)

            yield* openPanel({ page, kind: 'policies' })
            yield* seeAttached(page, '#policies-panel')
            yield* seeText(page, '[data-policy-facts="no force push"]', 'input matches')
            assert.strictEqual(yield* count(page, '[data-policies-check-tool], [data-policies-check-input]'), 0, 'no id or JSON text field')
            yield* policiesShot(page, `policies-${viewport.name}-01-rules.png`)
            yield* Effect.promise(() => page.locator('[data-policies-operation]').click())
            yield* fill(page, '#policies-operation-popup input', 'threads rename')
            const option = page.locator('[data-policies-operation-option="threads.rename"]')
            yield* Effect.promise(() => option.waitFor({ timeout: 15_000 }))
            yield* policiesShot(page, `policies-${viewport.name}-02-picker.png`)
            yield* Effect.promise(() => option.click())
            const form = '[data-operation-form-fields="threads.rename"]'
            yield* seeAttached(page, form)
            // The thread is picked from the list, never typed as an id.
            yield* seeAttached(page, `${form} [data-tool-field="thread"] button`)
            yield* Effect.promise(() => page.locator(`${form} [data-tool-field="title"] input`).first().fill('WIP stuff'))
            yield* Effect.promise(() => page.locator('[data-policies-check]').click())
            yield* seeText(page, '[data-policies-verdict]', 'Denied by “no WIP titles”')
            yield* seeAttached(page, '[data-policy="no WIP titles"][data-policy-hit="true"]')
            yield* policiesShot(page, `policies-${viewport.name}-03-denied.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      240_000,
    )
  })
})
