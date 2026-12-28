import { assert, describe, it } from '@effect/vitest'
import { invokeOperation, jj } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  openSession,
  openSettings,
  platform,
  pressKey,
  runPageCommand,
  seeAttached,
  seeCount,
  seeGone,
  seeText,
  seeVisible,
  settingsTab,
  type Viewport,
} from '@notrecode/web-testing'

/**
 * The Leftovers panel on the real app, opened from Settings › Leftovers as a person does: one expired artifact, its
 * Remove, the confirmation as the page's modal (what it does, what cannot be undone, the focus on Cancel) and the row
 * still there after Cancel and after Escape. Then the clean-up of a thread whose folder lost its checkout and still holds
 * files: the dialog keeps it, counts what a person may want to read and saves it from there; screenshots under `apps/web/artifacts/` (desktop and phone) with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The clean-up of a thread's folder is what the owner decides on, so its pictures come in both colour schemes. */
const cleanups: ReadonlyArray<Viewport> = viewports.flatMap(viewport => [viewport, { ...viewport, name: `${viewport.name}-dark`, colorScheme: 'dark' }])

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
            [cli, 'ops', 'run', 'artifacts.put', JSON.stringify({ text: 'expired export bytes\n', name: 'old-export.bin', ttlSeconds: 1 })],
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
    // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the expiry is judged by a separate server process's real clock; 1 s is the shortest ttl artifacts.put accepts
    yield* Effect.sleep('1200 millis')
  })

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const CreatedWorkspace = Schema.fromJsonString(Schema.Struct({ path: Schema.String }))

/** What a person may still want to read in a thread's folder, under the names agents give it. */
const reading = ['.tmp/before.png', '.tmp/after.png', '.tmp/compare.html', 'build/council.html', '.tmp/report.md']

const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const project = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lost-folder-' }), 'postplan')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })

  return project
})

/** An archived thread with a wake armed since, whose folder lost its `.jj` and holds the files above. */
const seedLostFolder = (options: { readonly project: string; readonly call: (operation: string, input: Schema.Json) => Effect.Effect<string, unknown> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { call, project } = options
    const thread = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Compare the share dialog', project }))).id
    const folder = (yield* Schema.decodeUnknownEffect(CreatedWorkspace)(yield* call('workspaces.create', { thread, project }))).path
    yield* Effect.forEach(reading, file =>
      fs.makeDirectory(path.dirname(path.join(folder, file)), { recursive: true }).pipe(Effect.andThen(fs.writeFileString(path.join(folder, file), file))),
    )
    yield* fs.remove(path.join(folder, '.jj'), { recursive: true })
    yield* call('threads.archive', { thread })
    // Made after the archive: archiving turns off the automations a thread has.
    yield* call('triggers.create', {
      name: 'check the build',
      source: { type: 'timer', config: { after: '5h' } },
      action: { _tag: 'Wake', threadId: thread, message: 'Check the build' },
    })

    return { thread, folder }
  })

describe('web: the Leftovers panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens from Settings, lists an expired artifact, asks before removing it and keeps it on Cancel and on Escape; a clean-up keeps, counts and saves the files of a folder that lost its checkout; desktop and phone',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* makeProject
          const { paths, open, pageErrors, home } = yield* openSession(script, {
            devArgs: ['--project', project],
            env: { NOTRECODE_WEB_OWNER: '1' },
            homeInside: true,
          })
          yield* seedExpiredArtifact({ home, project })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `leftovers-${viewport.name}-${name}.png`)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Leftovers')
            yield* Effect.promise(() => page.locator('[data-leftovers-action="open-panel"]').click())
            // The panel opens behind the Settings dialog, which stays (plans/17 SO1): a person closes it to reach the panel.
            yield* seeAttached(page, '[data-leftovers-opened]')
            yield* Effect.promise(() => page.getByRole('button', { name: 'Close settings', exact: true }).click())
            yield* seeGone(page, '[data-leftovers-settings]')
            const row = '[data-leftovers-panel] [data-leftover]'
            yield* seeVisible(page, row, 20_000)
            yield* seeText(page, row, 'old-export.bin')
            yield* seeCount(page, row, 1)
            yield* shoot('01-panel')
            const dialog = '[role="alertdialog"] [data-receipt="remove"]'
            const ask = Effect.promise(() => page.locator(`${row} [data-row-action="remove"]`).first().click()).pipe(
              Effect.andThen(seeVisible(page, dialog, 15_000)),
            )
            yield* ask
            yield* seeText(page, dialog, 'Remove 1 copy?')
            yield* seeText(page, dialog, 'old-export.bin')
            yield* seeText(page, dialog, 'Cannot be undone.')
            // A stray Enter keeps everything: the focus starts on Cancel.
            yield* seeAttached(page, `${dialog} [data-receipt-cancel]:focus`)
            yield* shoot('02-confirm')
            yield* Effect.promise(() => page.locator(`${dialog} [data-receipt-cancel]`).click())
            yield* seeGone(page, dialog)
            yield* ask
            yield* pressKey(page, 'Escape')
            yield* seeGone(page, dialog)
            yield* seeText(page, row, 'old-export.bin')
            yield* Effect.promise(() => page.close())
          }

          // The clean-up of a thread whose folder lost its checkout: kept, counted, and saved from the dialog.
          for (const viewport of cleanups) {
            const page = yield* open(viewport)
            const attribute = (name: string) => Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content'))
            const server = yield* attribute('notrecode-server')
            const token = yield* attribute('notrecode-token')
            assert.isNotNull(server)
            assert.isNotNull(token)
            // Its own folder per viewport: files that are saved no longer keep theirs.
            const { thread, folder } = yield* seedLostFolder({ project, call: (operation, input) => invokeOperation({ server, token, operation, input }) })
            yield* runPageCommand({ page, command: 'page.panel.open', input: { kind: 'leftovers', params: { thread } } })
            yield* seeVisible(page, '[data-leftovers-action="clean-up"]', 30_000)
            yield* Effect.promise(() => page.locator('[data-leftovers-action="clean-up"]').click())
            const kept = '[role="alertdialog"] [data-receipt-section="keep"] [data-receipt-kept]'
            yield* seeVisible(page, kept, 15_000)
            yield* seeText(page, kept, '5 unsaved files: ')
            yield* seeVisible(page, `${kept} [data-row-action="rescue"]`)
            yield* paths.shoot(page, `leftovers-${viewport.name}-03-files-kept.png`)
            yield* Effect.promise(() => page.locator(`${kept} [data-row-action="rescue"]`).click())
            yield* seeVisible(page, '[role="alertdialog"] [data-receipt="rescue"]', 15_000)
            yield* seeText(page, '[role="alertdialog"] [data-receipt="rescue"]', 'Save these 5 files?')
            yield* seeText(page, '[data-receipt-saves-to]', 'in ~/.notrecode/leftovers/rescued.')
            yield* paths.shoot(page, `leftovers-${viewport.name}-04-save-files.png`)
            yield* Effect.promise(() => page.locator('[data-receipt-run="rescue"]').click())
            yield* seeGone(page, '[role="alertdialog"]')
            for (const file of reading) assert.isTrue(yield* fs.exists(path.join(folder, file)), `${file} left the folder`)
            const rescued = path.join(home, 'leftovers', 'rescued')
            const save = (yield* fs.readDirectory(rescued)).find(name => name.startsWith(`${thread.slice(0, 8)}-`)) ?? ''
            const copies = (yield* fs.readDirectory(path.join(rescued, save), { recursive: true })).toSorted()
            for (const file of reading)
              assert.isTrue(
                copies.some(copy => copy.endsWith(file)),
                `${file} was not saved: ${copies.join(', ')}`,
              )
            yield* seeText(page, '[data-leftovers-notice]', 'Saved 5 files.')
            // The list is read again, and the saved files no longer keep the folder.
            yield* seeText(
              page,
              '[data-leftovers-panel] [data-leftover-why]',
              `Deletes its folder; its 5 files are saved in ~/.notrecode/leftovers/rescued/${save}`,
            )
            yield* paths.shoot(page, `leftovers-${viewport.name}-05-saved.png`)
            // Not pressed: it opens a window on the machine that runs this test (`saved-open.test.ts` covers what it opens and refuses).
            yield* seeText(page, '[data-leftovers-open-saved]', 'Open saved files')
            // Deleting now says the same as the row, and calls final only what no copy holds.
            yield* Effect.promise(() => page.locator('[data-leftovers-action="clean-up"]').click())
            const deleting = '[role="alertdialog"] [data-receipt-section="delete"]'
            yield* seeText(page, deleting, `Deletes its folder; its 5 files are saved in ~/.notrecode/leftovers/rescued/${save}`)
            yield* seeText(page, '[role="alertdialog"] [data-receipt-final]', 'with any build output and caches in it.')
            yield* seeText(page, '[role="alertdialog"] [data-receipt-back]', '1 automation, by turning it on again; 5 files, from their copies.')
            yield* seeText(page, '[role="alertdialog"] [data-receipt-run="remove"]', 'Turn off 1 automation, delete 1 folder')
            yield* paths.shoot(page, `leftovers-${viewport.name}-07-delete-saved.png`)
            // Edited while the question is open: the press on the button looks again, and nothing happens.
            yield* fs.writeFileString(path.join(folder, '.tmp/report.md'), 'edited after the save')
            yield* Effect.promise(() => page.locator('[role="alertdialog"] [data-receipt-run="remove"]').click())
            yield* seeGone(page, '[role="alertdialog"]')
            yield* seeText(page, '[data-leftovers-notice]', 'now holds 1 unsaved file: report.md (no longer matches its saved copy). Save it, then try again.')
            for (const file of reading) assert.isTrue(yield* fs.exists(path.join(folder, file)), `${file} was deleted`)
            // The whole clean-up was refused, the automation too, and the list says why without another press.
            yield* seeText(page, '[data-leftovers-panel]', 'Turn off')
            yield* seeText(page, '[data-leftovers-panel]', '1 unsaved file: report.md (no longer matches its saved copy). The other 4 are saved in')
            yield* seeVisible(page, '[data-leftovers-panel] [data-leftover] [data-row-action="rescue"]')
            yield* paths.shoot(page, `leftovers-${viewport.name}-08-edited.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One session for both stories (`system-boots`): dev server and Chromium, an artifact through the CLI, a jj project and a
      // thread's workspace, then two viewports and four.
      240_000,
    )
  })
})
