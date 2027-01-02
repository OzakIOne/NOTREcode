import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { contentSkip, listFiles } from '@notrecode/runtime/content-hash'
import { SourceRule } from '@notrecode/runtime/plugin-source'
import { buildIslands } from '../src/island-build.ts'

/**
 * Step 3 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): a draft of a built-in plugin is a copy of
 * its package folder (`plugins.edit.start`, change pumounmkzuww), and the host builds the view that draft holds with
 * `buildIslands`. Almost every panel ships with NOTREcode, so the views step 3 names are the two that did not build from
 * such a copy, for two causes this case measured:
 * - the page lent less than its own views use (`2c349608c31c9395`): `src/ui/files.ts` was refused for `Context`, `Match`
 *   and `onServerMachine`, the thread list for `Button`, `MenuTrigger`, `Array`, `Clock`, `Layer`, `Match`, `Record`,
 *   seven `Stream` members, `inlineError`, `menuSheet`, `popupHeight`, `srOnly`, `pageOperations` and `pageSlots`;
 * - a draft holds no `node_modules`, so nothing resolved the page's own packages (`69a3557288e280d1`:
 *   `@notrecode/web-plugin/column-handle` from `src/ui/files.ts`).
 */

/** The two views step 3 names, as the page's island table names them (`apps/web/src/web/plugin-islands.gen.ts`). */
const views = [
  { plugin: 'tools-core', entry: 'src/ui/files.ts', name: 'files' },
  { plugin: 'threads', entry: 'src/ui/thread-list.ts', name: 'thread-list' },
] as const

describe('a built-in view, built from the draft of its plugin', () => {
  for (const view of views)
    it.effect(
      `${view.name}: the copy of ${view.plugin}'s package folder a draft holds builds into ui/`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repo = path.resolve(import.meta.dirname, '..', '..', '..')
          // A draft lives under the checkout's own folder (`plugins.edit.start` writes `<folder>/.notrecode/plugin-drafts`),
          // never beside the package it copies: beside it, the view would find the dependencies that folder has installed,
          // which is exactly what hides this fault.
          const scratch = path.join(repo, '.tmp', 'builtin-view-build')
          yield* fs.makeDirectory(scratch, { recursive: true })
          const draft = yield* fs.makeTempDirectoryScoped({ directory: scratch, prefix: `${view.plugin}-` })
          const files = path.join(draft, 'files')
          const folder = path.join(repo, 'plugins', view.plugin)
          // What `plugins.edit.start` copies into a draft: the source, without the dependencies or a build's output.
          for (const file of yield* listFiles(folder, new Set([...contentSkip, ...SourceRule.outputFolders]))) {
            yield* fs.makeDirectory(path.dirname(path.join(files, file)), { recursive: true })
            yield* fs.copyFile(path.join(folder, file), path.join(files, file))
          }
          assert.isFalse(yield* fs.exists(path.join(files, 'node_modules')), 'a draft holds no installed dependencies')

          yield* buildIslands({
            root: files,
            islands: [{ entry: view.entry, name: view.name }],
            // The draft's own imports resolve as the package folder it was copied from does.
            resolveFrom: folder,
          })
          const code = yield* fs.readFileString(path.join(files, 'ui', `${view.name}.js`))
          assert.include(code, 'IslandParams', 'the view loads on the page’s own island parameters')
          assert.isTrue(yield* fs.exists(path.join(files, 'ui', `${view.name}.css`)), 'its atoms are built beside it')
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      // One Vite build of a whole view.
      120_000,
    )
})
