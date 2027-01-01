import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { BuildInputs } from '../src/build-inputs.ts'

/**
 * A stored page is reused only while the source it was built from is the source the tree holds now. A page that was built
 * before a label moved (`Automations` → `Triggers`, in `plugins/triggers/src/ui-metadata.ts`) must be refused, even though
 * that file was not in the module list the old page recorded: the store is machine-wide, and a stale page there answers
 * every test that reads it (the thread-line before pictures, 2027-01-01).
 */
describe('a stored web page is refused once its source moved', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('an edit to a plugin source file the old page never read makes the stored page stale', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-build-inputs-' })
        const outDir = path.join(root, 'page')
        const source = path.join(root, 'plugins', 'triggers', 'src', 'ui-metadata.ts')
        yield* fs.makeDirectory(path.dirname(source), { recursive: true })
        yield* fs.makeDirectory(outDir)
        yield* fs.writeFileString(source, "export const title = 'Automations'\n")
        // The page recorded its module list without this file: it is a server-side source its bundle never imported.
        yield* BuildInputs.record({ root, outDir, moduleIds: [] })
        assert.isTrue(yield* BuildInputs.current({ root, outDir }), 'the page is current before any edit')

        yield* fs.writeFileString(source, "export const title = 'Triggers'\n")

        assert.isFalse(yield* BuildInputs.current({ root, outDir }), 'the page built from the old label is refused')
      }),
    )
  })
})
