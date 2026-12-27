// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import { KeyHints } from '../src/keys.ts'

/**
 * Owner round 33 #10 (r33-img10): a layout menu names the key beside each entry a key runs, as Linear's menus do, read
 * from the one key table; entries no key runs show nothing.
 */
describe('key hints in layout menus', () => {
  it('writes a binding as Apple keyboards print it, and as typed elsewhere', () => {
    expect(KeyHints.label({ keys: 'Ctrl+Alt+\\', apple: true })).toBe('⌃⌥\\')
    expect(KeyHints.label({ keys: 'Ctrl+Alt+Shift+B', apple: true })).toBe('⌃⌥⇧B')
    expect(KeyHints.label({ keys: 'Ctrl+Alt+Enter', apple: true })).toBe('⌃⌥↵')
    expect(KeyHints.label({ keys: 'Ctrl+Alt+Enter', apple: false })).toBe('Ctrl+Alt+Enter')
  })

  it('labels the entries a key runs, Dock with Float’s key, and leaves the others bare', () => {
    const menu = document.createElement('div')
    for (const action of ['splitRight', 'dock', 'focus', 'toLeft', 'openCopy']) {
      const item = document.createElement('button')
      item.setAttribute('data-wb-action', action)
      menu.append(item)
    }
    KeyHints.labelMenu(menu)
    const keys = [...menu.children].map(item => item.getAttribute('data-wb-keys'))
    expect(keys.slice(0, 3).every(label => label !== null && label.length > 0)).toBe(true)
    expect(keys.slice(3)).toEqual([null, null])
  })

  it('labels a sidebar menu’s Hide entry with that sidebar’s toggle key', () => {
    const menu = document.createElement('div')
    for (const side of ['left', 'right']) {
      const item = document.createElement('button')
      item.setAttribute('data-wb-dock-toggle', side)
      menu.append(item)
    }
    KeyHints.labelMenu(menu)
    const keys = [...menu.children].map(item => item.getAttribute('data-wb-keys'))
    expect(keys.map(label => label?.endsWith('B'))).toEqual([true, true])
    expect(keys[0]).not.toBe(keys[1])
  })
})
