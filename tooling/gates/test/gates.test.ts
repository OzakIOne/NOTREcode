import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { FanInGraph } from '../../fan-in/graph.ts'
import { generated } from '../../regen/generated.ts'
import { Gates } from '../gates.ts'

/** Which declared gates a changed-path set invalidates: whole path segments, no globs. */
describe('gates', () => {
  it.effect('matches gate paths on whole segments and reruns a gate that declares none', () =>
    Effect.sync(() => {
      const declared = Gates.gateList({ regen: true, budgetRange: { base: 'a'.repeat(40), tip: 'b'.repeat(40) } })
      // `packages` covers `packages/src/a.ts`, never `packages-other/a.ts`: no globs, and no accidental prefix hits.
      assert.deepStrictEqual(Gates.selectGates({ changedPaths: ['packages-other/x.ts'], declared }).invalidated, [])
      assert.deepStrictEqual(
        Gates.selectGates({ changedPaths: ['packages/transport/src/x.ts'], declared }).invalidated.map(gate => gate.name),
        ['typecheck', 'lint', 'fmt', 'regen', 'map', 'features', 'obvious'],
      )
      // A gate that declares no paths reads the whole tree, so any move invalidates it.
      const wholeTree = { name: 'whole-tree', command: ['true'], timeout: '1 second', hint: 'nothing to fix' } as const
      assert.deepStrictEqual(
        Gates.selectGates({ changedPaths: ['docs/notes.md'], declared: [wholeTree] }).invalidated.map(gate => gate.name),
        ['whole-tree'],
      )
    }),
  )

  it.effect('names the tooling folders the generators import for the regen gate, no more and no fewer', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const scripts = generated
        .flatMap(entry => [...entry.regenerate('scratch'), ...(entry.verify?.('scratch') ?? [])])
        .filter(argument => argument.endsWith('.ts') && !argument.startsWith('scratch/'))
      const entries = [...new Set(['tooling/regen/main.ts', ...scripts])]
      const loaded = yield* FanInGraph.closure({ root, entries })
      assert.includeMembers([...loaded], entries, 'a generator script the tree does not have')
      const imported = new Set(loaded.flatMap(file => /^tooling\/[^/]+(?=\/)/u.exec(file) ?? []))
      const regen = Gates.gateList({ regen: true, budgetRange: { base: 'a'.repeat(40), tip: 'b'.repeat(40) } }).find(gate => gate.name === 'regen')
      const listed = regen?.paths?.filter(path => path.startsWith('tooling/')) ?? []
      assert.deepStrictEqual(listed.toSorted(), [...imported].toSorted(), 'fix `regeneratedFrom` in tooling/land/gate-inputs.ts')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
