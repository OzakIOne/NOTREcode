import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unitsOf } from '../../cache/packages.ts'
import { Tree } from '../../composition/tree.ts'
import { Outside } from '../outside.ts'
import { Uncovered } from '../uncovered.ts'

const Config = Schema.fromJsonString(Schema.Struct({ include: Schema.Array(Schema.String) }))

describe('every source has a typecheck', () => {
  it('names a source in a folder nobody listed, and an exception nothing needs any more', () => {
    const verdict = Uncovered.judge({
      files: ['tooling/new/main.ts', 'tooling/new/notes.md', 'tooling/old/main.ts', 'tooling/known/view.tsx', 'plugins/a/src/a.ts', 'plugins/a/ui.mts'],
      include: ['plugins/*/src', 'tooling/old'],
      exceptions: [
        { entry: 'tooling/known', reason: 'planted' },
        { entry: 'tooling/old', reason: 'listed since' },
        { entry: 'tooling/gone', reason: 'deleted since' },
      ],
    })
    assert.deepStrictEqual(verdict, { missing: ['tooling/new/main.ts', 'plugins/a/ui.mts'], stale: ['tooling/old', 'tooling/gone'] })
  })

  // reason: walks the tree, which a loaded landing host slows further
  it.effect(
    'the root tsconfig lists every source, or an exception says why not',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..', '..', '..')
        const { include } = yield* Schema.decodeUnknownEffect(Config)(yield* fs.readFileString(path.join(root, 'tsconfig.json')))
        const files = yield* Tree.files({ root, directory: '', keep: Uncovered.isSource })
        assert.isAbove(files.length, 1000, 'the walk read the repository')
        const verdict = Uncovered.judge({ files, include, exceptions: Uncovered.exceptions })
        assert.deepStrictEqual(verdict.missing, [], 'no typecheck reads these files: add their folder to `include` in tsconfig.json and fix its errors')
        assert.deepStrictEqual(verdict.stale, [], 'these exceptions hold no unlisted file: delete them from tooling/typecheck/uncovered.ts')
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  // reason: walks the tree, which a loaded landing host slows further
  it.effect(
    'the landing gate hands the checker every file the root tsconfig lists',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..', '..', '..')
        const { include } = yield* Schema.decodeUnknownEffect(Config)(yield* fs.readFileString(path.join(root, 'tsconfig.json')))
        const files = yield* Tree.files({ root, directory: '', keep: Uncovered.isSource })
        const units = yield* unitsOf({ root, tree: new Map(files.map(file => [file, ''])) })
        const handed = new Set(units.flatMap(unit => unit.include))
        const reached = (file: string) => file.split('/').some((_, index, parts) => handed.has(parts.slice(0, index + 1).join('/')))
        const listed = files.filter(file => Outside.listed(file, include))
        assert.isAbove(listed.length, 1000, 'the walk read the repository')
        assert.deepStrictEqual(
          listed.filter(file => !reached(file)),
          [],
          'no gate unit holds these files: the gate would be green whatever they say',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
