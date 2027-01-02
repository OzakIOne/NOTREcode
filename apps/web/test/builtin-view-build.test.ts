import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { draftSourceSkip } from '../../../plugins/plugin-manager/src/admission.ts'
import { Store } from '../../../plugins/plugin-manager/src/store.ts'
import { buildIslands } from '../src/island-build.ts'

/**
 * Step 3 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md): a draft of a built-in plugin is a copy of
 * its package folder (`plugins.edit.start`, change pumounmkzuww), and the host builds the view that draft holds with
 * `buildIslands`. Almost every panel ships with NOTREcode, so the views that do not build from such a copy are what step 3
 * has to get past.
 *
 * Why each fails today (red `2c349608c31c9395`, both cases on their first file): the page lends less than its
 * own views use, so `unlent` refuses the entry before anything is resolved.
 * - the files view (`src/ui/files.ts`): `onServerMachine` from `@notrecode/web-plugin/viewer`, `Context` and
 *   `Match` from `effect`.
 * - the thread list (`src/ui/thread-list.ts`): `Button` and `MenuTrigger` from `@effect/ui-kit`, `Array`,
 *   `Clock`, `Layer`, `Match`, `Record` and seven `Stream` members from `effect`, `inlineError`, `menuSheet`,
 *   `popupHeight` and `srOnly` from `@notrecode/web-plugin/design`, `pageOperations` and `pageSlots` from
 *   `@notrecode/web-plugin/page-sources`.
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
          yield* Store.copyTree({ from: path.join(repo, 'plugins', view.plugin), to: files, skip: draftSourceSkip })
          assert.isFalse(yield* fs.exists(path.join(files, 'node_modules')), 'a draft holds no installed dependencies')

          yield* buildIslands({ root: files, islands: [{ entry: view.entry, name: view.name }] })
          const code = yield* fs.readFileString(path.join(files, 'ui', `${view.name}.js`))
          assert.include(code, 'IslandParams', 'the view loads on the page’s own island parameters')
          assert.isTrue(yield* fs.exists(path.join(files, 'ui', `${view.name}.css`)), 'its atoms are built beside it')
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      // One Vite build of a whole view.
      120_000,
    )
})
