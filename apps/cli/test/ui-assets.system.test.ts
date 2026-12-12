import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * A compiled `mao` carries every built-in plugin's `ui/` folder. Before that, a bundle served no plugin UI at all: the
 * plugin root resolves inside the bundle (`$bunfs`), so `ui.module` failed with "the plugin has no ui/ folder" and every
 * panel said "This view could not load". This builds the bundle, copies it outside the checkout, and reads two UI files
 * from it — one served by its plugin's own setup (`server-clients`, rooted at `import.meta.url`), one from the layout's
 * `uiRoots` map (`task-collab`, listed in `packages/runtime/src/layout-builtin.ts`) — so both paths that resolved a
 * folder on disk answer from the embedded map instead.
 */

const root = new URL('../../../', import.meta.url)

describe('the plugin UI in a built bundle', () => {
  it.live(
    'a bundle copied away from the checkout serves a built-in plugin ui file',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const project = yield* path.fromFileUrl(root)
          const work = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-ui-assets-' })
          const dist = path.join(work, 'dist')
          const elsewhere = path.join(work, 'elsewhere')
          const home = path.join(work, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          const env = { HOME: home, NOTRECODE_HOME: home, NOTRECODE_OPEN: '0' }

          const built = yield* spawner.exitCode(
            ChildProcess.make('node', [path.join(project, 'apps/cli/build.ts'), '--no-binaries', '--no-web', '--out-dir', dist], {
              cwd: project,
              stdout: 'ignore',
              stderr: 'inherit',
            }),
          )
          assert.strictEqual(built, 0)
          yield* fs.copy(dist, elsewhere, { overwrite: true })

          /** One `ui.module` call from the copied bundle: the JSON output is the file's source, hash and content type. */
          const read = (input: { readonly plugin: string; readonly path: string }) =>
            spawner.string(
              ChildProcess.make(globalThis.process.execPath, [path.join(elsewhere, 'mao.mjs'), 'ops', 'run', 'ui.module', JSON.stringify(input)], {
                cwd: elsewhere,
                env,
                extendEnv: true,
                stdin: 'ignore',
                stdout: 'pipe',
                stderr: 'pipe',
              }),
              { includeStderr: true },
            )

          const chip = yield* read({ plugin: 'server-clients', path: 'ui/clients-chip.js' })
          const chipSource = yield* fs.readFileString(path.join(project, 'plugins/server-clients/ui/clients-chip.js'))
          const marker = chipSource.split('\n').find(line => line.startsWith('export default')) ?? 'export default'
          assert.include(chip, marker, 'the bundle answers the plugin file it carries')
          assert.include(chip, '"contentType": "text/javascript"')

          const tasks = yield* read({ plugin: 'task-collab', path: 'ui/tasks.html' })
          const tasksSource = yield* fs.readFileString(path.join(project, 'plugins/task-collab/ui/tasks.html'))
          const title = tasksSource.split('\n').find(line => line.includes('<title>')) ?? '<title>Tasks</title>'
          assert.include(tasks, title, 'the layout uiRoots path reads the map')
          assert.include(tasks, '"contentType": "text/html"')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // A rolldown build of the whole CLI (no web UI) plus three boots of it.
    180_000,
  )
})
