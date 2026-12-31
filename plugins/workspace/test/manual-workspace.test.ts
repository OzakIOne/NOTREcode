import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { workspaceListing } from '../src/jj-leftovers.ts'

it.effect('lists a fresh manual copy with its bytes without widening reap or following links', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'manual-copy-' })
    const nested = path.join(root, 'nested')
    yield* fs.makeDirectory(nested)
    yield* fs.writeFileString(path.join(nested, 'file'), 'hello')
    yield* fs.symlink(nested, path.join(root, 'link'))
    const entry = { root, name: 'experiment', at: 2000 }
    const deps = { fs, path }
    assert.deepStrictEqual(yield* workspaceListing(deps, entry, 1000, 'list'), { displayOnly: true, sizeBytes: 5 })
    assert.isNull(yield* workspaceListing(deps, entry, 1000, 'reap'))
    assert.isNull(yield* workspaceListing(deps, { ...entry, name: 'agent-new' }, 1000, 'list'))
    assert.deepStrictEqual(yield* workspaceListing(deps, entry, 3000, 'list'), { displayOnly: false, sizeBytes: 5 })
  }).pipe(Effect.provide(NodeServices.layer)),
)
