import { describe, expect, it } from 'vitest'
import { mergeRecord, mergeResults } from '../merge-record.ts'

/**
 * A gate's run records the files it ran; the lander folds the ones its map lacks back in, so a test file added since
 * main-check's last full run is recorded after its first gate instead of running on every gate (2026-12-13: a Dec 8 map
 * left 201 unit files unrecorded on a docs fold).
 */
const map = {
  version: 2,
  projects: { unit: { modules: ['a.ts', 'a.test.ts'], files: { 'a.test.ts': { deps: [1, 0] } } } },
}

const run = {
  projects: {
    unit: {
      modules: ['b.test.ts', 'a.ts', 'z.ts', 'a.test.ts'],
      files: { 'b.test.ts': { deps: [0, 1, 2] }, 'a.test.ts': { deps: [3, 2] } },
    },
  },
}

describe('merge-record', () => {
  it('takes the rows the map lacks, re-interning their modules', () => {
    const merged = mergeRecord({ into: map, from: run })
    expect(merged.taken).toStrictEqual(['unit:b.test.ts'])
    const unit = merged.record.projects['unit']
    expect(unit?.modules).toStrictEqual(['a.ts', 'a.test.ts', 'b.test.ts', 'z.ts'])
    expect(unit?.files['b.test.ts']?.deps.map(at => unit.modules[at])).toStrictEqual(['b.test.ts', 'a.ts', 'z.ts'])
  })

  it('keeps the row the map has: a gate runs an unlanded line, main-check replaces known rows', () => {
    const unit = mergeRecord({ into: map, from: run }).record.projects['unit']
    expect(unit?.files['a.test.ts']?.deps.map(at => unit.modules[at])).toStrictEqual(['a.test.ts', 'a.ts'])
  })

  it('folds the durations of the new files only', () => {
    const merged = mergeResults({
      into: { projects: { unit: { files: { 'a.test.ts': { duration: 100 } } } } },
      from: { projects: { unit: { files: { 'a.test.ts': { duration: 9 }, 'b.test.ts': { duration: 40 } } } } },
    })
    expect(merged.projects['unit']?.files).toStrictEqual({ 'a.test.ts': { duration: 100 }, 'b.test.ts': { duration: 40 } })
  })
})

/**
 * main-check installs a fresh map over the lander's, which holds the rows gates folded in while the full run was going:
 * a file landed after the fresh run's sha would lose its row and run on every gate again. Only rows stamped after the
 * fresh run started survive; an older row the fresh map lacks is a file main no longer has.
 */
describe('merge-record --newer, a fresh map over the lander map', () => {
  const fresh = { projects: { unit: { modules: ['a.ts', 'a.test.ts'], files: { 'a.test.ts': { at: 2000, deps: [1, 0] } } } } }
  const lander = {
    projects: {
      unit: {
        modules: ['a.ts', 'a.test.ts', 'landed.test.ts', 'gone.test.ts'],
        files: {
          'a.test.ts': { at: 1000, deps: [1, 0] },
          'landed.test.ts': { at: 2500, deps: [2, 0] },
          'gone.test.ts': { at: 900, deps: [3] },
          'unstamped.test.ts': { deps: [0] },
        },
      },
    },
  }

  it('keeps nothing when the fresh map has no stamped row: it cannot tell newer rows from stale ones', () => {
    expect(mergeRecord({ into: map, from: lander, newer: true }).taken).toStrictEqual([])
  })

  it('keeps the rows gates recorded after the fresh run started, and drops older and unstamped ones', () => {
    const merged = mergeRecord({ into: fresh, from: lander, newer: true })
    expect(merged.taken).toStrictEqual(['unit:landed.test.ts'])
    const unit = merged.record.projects['unit']
    expect(Object.keys(unit?.files ?? {}).sort()).toStrictEqual(['a.test.ts', 'landed.test.ts'])
    expect(unit?.files['a.test.ts']).toStrictEqual({ at: 2000, deps: [1, 0] })
    expect(unit?.files['landed.test.ts']?.deps.map(at => unit.modules[at])).toStrictEqual(['landed.test.ts', 'a.ts'])
  })

  it('folds the durations of the kept rows only', () => {
    const merged = mergeResults({
      into: { projects: { unit: { files: { 'a.test.ts': { duration: 100 } } } } },
      from: { projects: { unit: { files: { 'a.test.ts': { duration: 9 }, 'landed.test.ts': { duration: 40 }, 'gone.test.ts': { duration: 7 } } } } },
      only: ['unit:landed.test.ts'],
    })
    expect(merged.projects['unit']?.files).toStrictEqual({ 'a.test.ts': { duration: 100 }, 'landed.test.ts': { duration: 40 } })
  })
})
