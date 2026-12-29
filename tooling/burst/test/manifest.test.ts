import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { BurstPlanner, SliceManifest } from '../manifest.ts'

/**
 * The manifest is the burst's only contract with its executors: every slice owns exact files, so two slices can never
 * write one file, and the waves never exceed the live-child cap. A manifest that would break either is refused before
 * any executor starts, with the fix named — the failure a burst paid for once (two executors, one file, a hand merge).
 */

const slice = (id: string, touchset: ReadonlyArray<string>, overrides: Record<string, string> = {}) => ({
  id,
  title: `${id} title`,
  touchset,
  acceptance: 'its new test is green',
  precheck: 'node --run burst:precheck',
  ...overrides,
})

const manifest = (slices: ReadonlyArray<ReturnType<typeof slice>>) => ({
  version: 1 as const,
  id: 'burst-2026-12-12',
  title: 'Burst: docs sweep',
  expectedBase: null,
  slices,
})

describe('slice manifest', () => {
  it('plans waves that fit the live-child cap, in manifest order', () => {
    const planned = BurstPlanner.planOf({
      manifest: manifest([
        slice('a', ['docs/a.md']),
        slice('b', ['docs/b.md']),
        slice('c', ['docs/c.md']),
        slice('d', ['docs/d.md']),
        slice('e', ['docs/e.md']),
      ]),
      liveChildCap: 2,
    })
    expect(planned.refusal).toBeNull()
    expect(planned.waves.map(wave => wave.map(entry => entry.id))).toEqual([['a', 'b'], ['c', 'd'], ['e']])
  })

  it('refuses two slices that own the same file and names both', () => {
    const refusal = BurstPlanner.refusalOf(manifest([slice('a', ['docs/a.md', 'docs/shared.md']), slice('b', ['docs/shared.md'])]))
    expect(refusal?.message).toContain('slices a and b')
    expect(refusal?.message).toContain('docs/shared.md')
    expect(refusal?.hint).toContain('one owning slice')
  })

  it('refuses a touchset entry that is a glob, a directory or an absolute path', () => {
    for (const touchset of [['docs/*.md'], ['docs/'], ['/Users/someone/docs/a.md']]) {
      const refusal = BurstPlanner.refusalOf(manifest([slice('a', touchset)]))
      expect(refusal, JSON.stringify(touchset)).not.toBeNull()
      expect(refusal?.hint).not.toBe('')
    }
  })

  it('refuses a slice that owns no file, and two slices sharing an id', () => {
    expect(BurstPlanner.refusalOf(manifest([slice('a', [])]))?.message).toContain('slice a owns no file')
    expect(BurstPlanner.refusalOf(manifest([slice('a', ['docs/a.md']), slice('a', ['docs/b.md'])]))?.message).toContain('two slices share the key a')
  })

  it('refuses a live-child cap outside the session cap', () => {
    expect(BurstPlanner.refusalOf({ manifest: manifest([slice('a', ['docs/a.md'])]), liveChildCap: 0 })).not.toBeNull()
    expect(BurstPlanner.refusalOf({ manifest: manifest([slice('a', ['docs/a.md'])]), liveChildCap: 13 })).not.toBeNull()
    expect(BurstPlanner.refusalOf({ manifest: manifest([slice('a', ['docs/a.md'])]), liveChildCap: 12 })).toBeNull()
  })

  it('holds the burst while the base it was planned on has moved (a repo-wide change is in flight)', () => {
    const withBase = { ...manifest([slice('a', ['docs/a.md'])]), expectedBase: '9cd3612c4354ae4823a3244eca745cf67e63f305' }
    expect(BurstPlanner.baseRefusalOf({ expectedBase: withBase.expectedBase, actualBase: withBase.expectedBase })).toBeNull()
    expect(BurstPlanner.baseRefusalOf({ expectedBase: withBase.expectedBase, actualBase: 'd43ab76c0000000000000000000000000000000f' })?.hint).toContain(
      'Hold the burst',
    )
  })

  it('decodes the checked-in example manifest and refuses an unknown version', () => {
    const decoded = Schema.decodeUnknownSync(SliceManifest)(manifest([slice('a', ['docs/a.md'])]))
    expect(decoded.slices[0]?.touchset).toEqual(['docs/a.md'])
    expect(() => Schema.decodeUnknownSync(SliceManifest)({ ...manifest([]), version: 2 })).toThrow()
  })

  it.effect('plans the checked-in example manifest without a refusal', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.resolve(import.meta.dirname, '../../../.agents/skills/plan-and-delegate/burst/manifest.example.json')
      const example = Schema.decodeUnknownSync(Schema.fromJsonString(SliceManifest))(yield* fs.readFileString(file))
      expect(BurstPlanner.refusalOf(example)).toBeNull()
      expect(BurstPlanner.planOf({ manifest: example, liveChildCap: 2 }).waves.map(wave => wave.length)).toEqual([2])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
