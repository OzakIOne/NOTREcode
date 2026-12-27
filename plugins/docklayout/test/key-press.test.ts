// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { KeyPress } from '../src/keys.ts'

const shown = { menuOpen: false, focused: false, closing: false }

/** A key press after `target` heard it, as the page's listener reads it. */
const pressed = (init: KeyboardEventInit, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('what a key press asks of the layout', () => {
  it('Escape answers the close question first, then an open menu, then focus, else nothing', () => {
    const escape = pressed({ key: 'Escape' })
    assert.deepStrictEqual(KeyPress.messageFor(escape, { menuOpen: true, focused: true, closing: true }), { _tag: 'CancelledClose' })
    assert.deepStrictEqual(KeyPress.messageFor(escape, { menuOpen: true, focused: true, closing: false }), { _tag: 'ToggledMenu', menu: null })
    assert.deepStrictEqual(KeyPress.messageFor(escape, { ...shown, focused: true }), { _tag: 'Pressed', command: 'focus' })
    assert.isUndefined(KeyPress.messageFor(escape, shown))
  })

  it('a bound key runs its command and a digit picks the saved layout at that place', () => {
    assert.deepStrictEqual(KeyPress.messageFor(pressed({ code: 'KeyZ', ctrlKey: true, altKey: true }), shown), { _tag: 'Pressed', command: 'focus' })
    assert.deepStrictEqual(KeyPress.messageFor(pressed({ code: 'Digit2', ctrlKey: true, altKey: true }), shown), { _tag: 'ChosePreset', name: '', index: 2 })
    assert.isUndefined(KeyPress.messageFor(pressed({ code: 'KeyZ' }), shown))
  })

  it('a press while typing, or one something else answered, is not the layout’s', () => {
    assert.isUndefined(KeyPress.messageFor(pressed({ key: 'Escape' }, document.createElement('textarea')), { ...shown, menuOpen: true }))
    const answered = pressed({ key: 'Escape' })
    answered.preventDefault()
    assert.isUndefined(KeyPress.messageFor(answered, { ...shown, menuOpen: true }))
  })
})

it('keeps the fallback shortcuts out of dialogs', () => {
  const close = pressed({ code: 'KeyW', ctrlKey: true, altKey: true })
  const reopen = pressed({ code: 'KeyT', ctrlKey: true, altKey: true, shiftKey: true })
  const dialog = document.createElement('dialog')
  dialog.open = true
  document.body.append(dialog)
  try {
    assert.isUndefined(KeyPress.messageFor(close, shown))
    assert.isUndefined(KeyPress.messageFor(reopen, shown))
  } finally {
    dialog.remove()
  }
  assert.deepStrictEqual(KeyPress.messageFor(close, shown), { _tag: 'Pressed', command: 'closeTab' })
  assert.deepStrictEqual(KeyPress.messageFor(reopen, shown), { _tag: 'Pressed', command: 'reopenTab' })
})

it('in the installed window a dialog holds Cmd+W or Ctrl+W without giving it to the window, also from the message box', () => {
  const media = window.matchMedia
  window.matchMedia = query => media.call(window, query === '(display-mode: standalone)' ? 'all' : query)
  const apple = /mac/iu.test(navigator.platform)
  const mods = { code: 'KeyW', metaKey: apple, ctrlKey: !apple }
  const box = document.createElement('textarea')
  const dialog = document.createElement('dialog')
  document.body.append(box, dialog)
  try {
    const typing = pressed(mods, box)
    assert.deepStrictEqual(KeyPress.messageFor(typing, { ...shown, tabs: true }), { _tag: 'Pressed', command: 'closeTab' })
    dialog.open = true
    const held = pressed(mods, box)
    assert.isUndefined(KeyPress.messageFor(held, { ...shown, tabs: true }))
    assert.isTrue(held.defaultPrevented)
    const last = pressed(mods, box)
    assert.isUndefined(KeyPress.messageFor(last, { ...shown, tabs: false }))
    assert.isFalse(last.defaultPrevented)
  } finally {
    window.matchMedia = media
    box.remove()
    dialog.remove()
  }
})

it('a dialog inside a closed popover does not hold the tab keys', () => {
  const layer = document.createElement('div')
  layer.setAttribute('popover', 'manual')
  const sheet = document.createElement('div')
  sheet.setAttribute('role', 'dialog')
  layer.append(sheet)
  document.body.append(layer)
  try {
    const press = () => KeyPress.messageFor(pressed({ code: 'KeyW', ctrlKey: true, altKey: true }), shown)
    assert.deepStrictEqual(press(), { _tag: 'Pressed', command: 'closeTab' })
    layer.removeAttribute('popover')
    assert.isUndefined(press())
  } finally {
    layer.remove()
  }
})
