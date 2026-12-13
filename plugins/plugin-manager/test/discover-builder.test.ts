import { describe, expect, it } from '@effect/vitest'
import { ProfileBuilder } from '../src/ui/discover/builder.ts'
import { catalog } from './fixtures/discover-catalog.ts'

describe('the builder model', () => {
  it('round trips its state through the URL fragment', () => {
    const hash = ProfileBuilder.stateToHash(ProfileBuilder.presetState(catalog(), catalog().presets[0]!))
    const state = ProfileBuilder.stateFromHash(catalog(), '#' + hash)
    expect([...state.switches]).toEqual([['goals', false]])
  })

  it('drops an unknown plugin and an invalid value when the page reads the fragment back', () => {
    const state = ProfileBuilder.stateFromHash(catalog(), '#on=nope&set.goals.maxRounds=99&set.goals.mode="fast"')
    expect([...state.switches]).toEqual([])
    // A valid value the page read back is kept; a default-equal one simply is not a change.
    expect([...state.values]).toEqual([['goals.mode', 'fast']])
  })

  it('keeps a value that fits its control, and reports one that does not', () => {
    const goals = catalog().plugins[0]!
    const rounds = goals.settings[0]!
    const mode = goals.settings[1]!
    expect(ProfileBuilder.invalidValue(rounds, 4)).toBeUndefined()
    expect(ProfileBuilder.invalidValue(rounds, 11)).toBe('expects at most 10')
    expect(ProfileBuilder.invalidValue(rounds, 2.5)).toBe('expects a whole number')
    expect(ProfileBuilder.invalidValue(mode, 'careful')).toBeUndefined()
    expect(ProfileBuilder.invalidValue(mode, 'reckless')).toBe('expects one of fast, careful')
  })

  it('edits no secret and no whole-config blob', () => {
    const keys = ProfileBuilder.editableSettings(catalog().plugins[0]!).map(setting => setting.key)
    expect(keys).toEqual(['goals.maxRounds', 'goals.mode'])
  })

  it('exports changes only, with no secret anywhere in the document', () => {
    const state = { switches: new Map<string, boolean>(), values: new Map([['goals.maxRounds', 5]]) }
    const document = ProfileBuilder.exportDocument({ catalog: catalog(), state, exportedAt: '2026-11-28T00:00:00.000Z' })
    expect(document.format).toBe('notrecode.config')
    expect(document.version).toBe(1)
    expect(document.settings).toEqual([{ key: 'goals.maxRounds', scope: 'installation', value: 5 }])
    expect(document.secrets).toEqual([])
    expect(JSON.stringify(document)).not.toContain('goals.token')
  })

  it('starts empty and lists one command per change', () => {
    expect(ProfileBuilder.emptyState.switches.size).toBe(0)
    expect(ProfileBuilder.setCommands(catalog(), { switches: new Map([['backlog', true]]), values: new Map() })).toEqual([
      'notre config set backlog.enabled true',
    ])
  })
})
