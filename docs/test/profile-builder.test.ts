import { describe, expect, it } from '@effect/vitest'
import { ProfileBuilder } from '../src/profile-builder.ts'

/**
 * The docs page keeps its own import path while the model lives in @notrecode/plugin-manager: this pins that the page still
 * builds the same three exports from the shared model, and that no secret reaches a document a reader can copy.
 */
describe('the docs profile builder', () => {
  const catalog = {
    plugins: [
      {
        id: 'goals',
        description: 'goals',
        version: null,
        enabledByDefault: true,
        permissions: [],
        operations: [],
        settings: [
          {
            key: 'goals.maxRounds',
            path: ['plugins', 'builtin', 'goals', 'config', 'maxRounds'],
            description: 'rounds',
            scopes: ['installation', 'project'],
            apply: 'restart',
            secret: false,
            default: 3,
            env: null,
            control: { _tag: 'Number' as const, integer: true, minimum: 1, maximum: 10 },
          },
        ],
      },
    ],
    presets: [{ name: 'minimal', description: 'small', enables: [], disables: [] }],
  }

  it('exports a notrecode.config document from the shared model, without secrets', () => {
    const document = ProfileBuilder.exportDocument({
      catalog,
      state: { switches: new Map(), values: new Map([['goals.maxRounds', 6]]) },
      exportedAt: '2026-11-28T00:00:00.000Z',
    })
    expect(document.format).toBe('notrecode.config')
    expect(document.settings).toEqual([{ key: 'goals.maxRounds', scope: 'installation', value: 6 }])
    expect(document.secrets).toEqual([])
  })

  it('still writes a linkable fragment for a configuration', () => {
    const state = ProfileBuilder.presetState(catalog, catalog.presets[0]!)
    expect(ProfileBuilder.stateToHash(state)).toBe('')
  })
})
