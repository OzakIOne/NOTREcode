import { assert, describe, it } from '@effect/vitest'
import { rerootWorkspaceState } from '../workspace-state.ts'

const recorded = (root: string) => ({
  lastValidatedTimestamp: 1,
  projects: { [root]: { name: 'notrecode' }, [`${root}/apps/cli`]: { name: '@notrecode/cli', version: '0.0.0' } },
  pnpmfiles: [],
  settings: { catalogs: { default: { effect: '4.1.7' } } },
  validation: { files: { [`${root}/pnpm-lock.yaml`]: { size: 1, digest: 'abc' } }, lockfile: 'abc', manifests: { '.': 'def' } },
})

describe('pnpm workspace state after the cached tree is unpacked in another folder', () => {
  it('moves every recorded path to the folder the tree now lives in, and keeps everything else', () => {
    const text = JSON.stringify(recorded('/cache/runs/run.old/runs/a'))
    const moved: unknown = JSON.parse(rerootWorkspaceState({ text, root: '/cache/runs/run.new/runs/b' }))
    assert.deepStrictEqual(moved, recorded('/cache/runs/run.new/runs/b'))
  })

  it('leaves a sibling folder that only shares the prefix alone', () => {
    const text = JSON.stringify({ projects: { '/w/a': { name: 'root' } }, validation: { files: { '/w/ab/pnpm-lock.yaml': {} } } })
    const moved: unknown = JSON.parse(rerootWorkspaceState({ text, root: '/w/b' }))
    assert.deepStrictEqual(moved, { projects: { '/w/b': { name: 'root' } }, validation: { files: { '/w/ab/pnpm-lock.yaml': {} } } })
  })

  it('returns a file that already names the folder, or is not a workspace state, unchanged', () => {
    const here = JSON.stringify(recorded('/w/b'))
    assert.strictEqual(rerootWorkspaceState({ text: here, root: '/w/b' }), here)
    assert.strictEqual(rerootWorkspaceState({ text: 'not json', root: '/w/b' }), 'not json')
    assert.strictEqual(rerootWorkspaceState({ text: '{"projects":{}}', root: '/w/b' }), '{"projects":{}}')
  })
})
