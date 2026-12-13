import { describe, expect, it } from '@effect/vitest'
import type { JsonValue } from '../src/ui/discover/catalog.ts'
import { decodeProjection, entryOf } from '../src/ui/discover/catalog.ts'

const projection = (extra: { readonly version?: number; readonly entries?: ReadonlyArray<JsonValue> } = {}) => ({
  version: 1,
  entries: [
    {
      id: 'goals',
      source: 'builtin',
      description: 'goals',
      pitch: 'a budget',
      readme: null,
      version: null,
      enabledByDefault: true,
      permissions: [],
      operations: [],
      settings: [],
      keySettings: [],
      useCases: [],
      screenshots: [],
      recordings: [],
      features: [],
      featuresSource: 'none',
      missing: ['evidence'],
    },
  ],
  media: [],
  ...extra,
})

describe('decoding the generated projection', () => {
  it('reads the version it knows', () => {
    const decoded = decodeProjection(projection())
    expect('projection' in decoded).toBe(true)
    if ('projection' in decoded) expect(entryOf(decoded.projection, 'goals')?.id).toBe('goals')
  })

  it('refuses another version with the rebuild command instead of half-rendering it', () => {
    const decoded = decodeProjection(projection({ version: 2 }))
    expect('refusal' in decoded).toBe(true)
    if ('refusal' in decoded) expect(decoded.refusal.hint).toContain('node --run docs:build')
  })

  it('refuses a manifest an entry short of the shape', () => {
    expect('refusal' in decodeProjection(projection({ entries: [{ id: 'goals' }] }))).toBe(true)
    expect('refusal' in decodeProjection(null)).toBe(true)
  })
})
