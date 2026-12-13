// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout'
import { shellPageActions } from '../src/web/page-actions.ts'
import { type PaletteQuery, pageActions } from '../src/web/shell-actions.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { bootModel } from './fixtures/shell-root.ts'

/**
 * Owner round 33 #19: named layouts from the command palette, as VS Code's and JetBrains' layout commands are palette
 * rows (View: Reset View Locations, Window | Layouts): a row per saved layout read from `docklayout.presets.list` once a
 * word typed names layouts, "Save layout as …" from the name typed, and Reset layout to default. Each is one page command,
 * so an agent reaches the same thing as a WebMCP tool.
 */
const query = (text: string): PaletteQuery => ({
  query: text,
  threadId: '',
  followedThreadId: '',
  runId: '',
  busy: false,
  runFailed: false,
  pendingApproval: null,
  composerOpen: false,
  canSend: false,
  canAttach: false,
  enabledPlugins: [],
  pluginsLoaded: false,
})

const action = (name: string) => {
  const found = pageActions().find(candidate => candidate.name === name)
  if (found === undefined) throw new Error(`${name} is not a page command`)
  return found
}

describe('named layouts in the palette', () => {
  it('lists a row per saved layout once a word names layouts, each switching to it', () => {
    const apply = action('layout.preset.apply')
    expect(apply.rows?.read(query('lay'))).toEqual({ operation: 'docklayout.presets.list', input: {} })
    expect(apply.rows?.read(query('thread'))).toBeUndefined()
    const answer = { presets: [{ name: 'Review', panels: 2, updatedAt: 1 }] }
    expect(apply.rows?.listed(query('layout'), answer).map(row => [row.label, row.input])).toEqual([['Layout: Review', { name: 'Review' }]])
    expect(apply.run({ m: ShellMessage, model: bootModel(), correlationId: '', input: { name: 'Review' } })).toEqual([
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.ChosePreset({ name: 'Review' }) }),
    ])
  })

  it('saves under the name typed after "save layout", and resets to the default', () => {
    const save = action('layout.preset.save')
    expect(save.palette(query('save layout as Fleet watch')).map(row => [row.label, row.input])).toEqual([
      ['Save layout as “Fleet watch”', { name: 'Fleet watch' }],
    ])
    expect(save.palette(query('layout'))).toEqual([])
    expect(save.run({ m: ShellMessage, model: bootModel(), correlationId: '', input: { name: 'Fleet watch' } })).toEqual([
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.SavedPresetAs({ name: 'Fleet watch' }) }),
    ])
    // Revert, rename and delete act on the layout shown (the status bar's layout chip draws the same entries).
    expect(
      action('layout.preset.revert')
        .palette(query('revert layout'))
        .map(row => row.label),
    ).toEqual(['Revert layout to saved'])
    expect(action('layout.preset.rename').run({ m: ShellMessage, model: bootModel(), correlationId: '', input: { name: 'Wide' } })).toEqual([
      ShellMessage.GotPanelsMessage({ message: LayoutMessage.RenamedPreset({ name: 'Wide' }) }),
    ])
    expect(action('layout.preset.remove').destructive).toBe(true)
    const reset = action('layout.reset')
    expect(reset.destructive).toBe(true)
    expect(typeof reset.run({ m: ShellMessage, model: bootModel(), correlationId: '', input: {} })).toBe('string')
    expect(reset.palette(query('reset layout')).map(row => [row.label, row.input])).toEqual([['Reset layout to default', { confirm: true }]])
  })

  it('is one WebMCP tool each, not a second copy from the layout package', () => {
    const names = shellPageActions(ShellMessage, () => bootModel()).map(tool => tool.name)
    for (const name of ['layout.preset.apply', 'layout.preset.save', 'layout.preset.revert', 'layout.preset.rename', 'layout.preset.remove', 'layout.reset'])
      expect(names.filter(each => each === name)).toHaveLength(1)
  })
})
