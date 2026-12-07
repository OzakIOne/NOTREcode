import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { workstreamAsksMerge } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.merge` writes the `dupe:` pointer (WH30): one field edit, not a new system. It previews by default,
 * moves the answer and rev evidence onto the canonical ask when the canonical lacks it, and refuses a self-merge or a
 * canonical that is itself a duplicate.
 */

const asks = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Files: reveal in Finder ^aaaa0001 state:open owner:person',
  '- [ ] Files: reveal it in the Finder ^bbbb0002 state:answered answer:#42851 owner:agent rev:c0000001',
  '- [ ] Pointee by another name ^cccc0003 state:open dupe:^aaaa0001',
].join('\n')

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'plans', 'work', 'asks.md'), asks)
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db'), file: path.join(root, 'plans', 'work', 'asks.md') }
})

describe('workstream.asks.merge', () => {
  it.effect('points the duplicate at the canonical ask and moves the evidence the canonical lacks; preview first', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const fs = yield* FileSystem.FileSystem
        const preview = yield* kernel.invoke(workstreamAsksMerge, { root: scratch.root, id: 'bbbb0002', into: 'aaaa0001' })
        assert.strictEqual(preview.applied, false)
        assert.strictEqual(preview.merged.dupe, 'aaaa0001')
        assert.strictEqual(preview.canonical.answer, '#42851')
        assert.deepStrictEqual(preview.canonical.revs, ['c0000001'])
        assert.strictEqual(yield* fs.readFileString(scratch.file), asks, 'a preview changes no file')

        const merged = yield* kernel.invoke(workstreamAsksMerge, { root: scratch.root, id: 'bbbb0002', into: 'aaaa0001', apply: true })
        assert.strictEqual(merged.applied, true)
        const after = yield* fs.readFileString(scratch.file)
        assert.match(after, /Files: reveal it in the Finder \^bbbb0002 state:answered answer:#42851 rev:c0000001 owner:agent dupe:\^aaaa0001/u)
        assert.match(after, /Files: reveal in Finder \^aaaa0001 state:open answer:#42851 rev:c0000001 owner:person/u)

        const self = yield* Effect.exit(kernel.invoke(workstreamAsksMerge, { root: scratch.root, id: 'aaaa0001', into: 'aaaa0001', apply: true }))
        assert.isTrue(Exit.isFailure(self))
        const chain = yield* Effect.exit(kernel.invoke(workstreamAsksMerge, { root: scratch.root, id: 'aaaa0001', into: 'cccc0003', apply: true }))
        assert.isTrue(Exit.isFailure(chain), 'a canonical ask is never a duplicate itself')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
