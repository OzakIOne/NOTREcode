// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ComposerEditor, defineComposerEditor } from '../src/web/views/composer-editor.ts'

/**
 * Owner 2026-12-11: typing right next to an `@Image1` chip turned it back into text (`@Image1x` is no token), and the
 * image fell out of the message. A reference is one atomic token: what is typed beside it never merges into it, and
 * Backspace over the space that keeps them apart takes the reference, not the space.
 */

const editor = (value: string) => {
  defineComposerEditor()
  const field = document.createElement(ComposerEditor.tag)
  assert.instanceOf(field, ComposerEditor)
  document.body.replaceChildren(field)
  field.imageTokens = ['@Image1']
  field.value = value
  return field
}

/** What a browser does when a key is typed with the caret beside the reference: the character lands in the text node there. */
const typeInto = (field: ComposerEditor, node: ChildNode | null, text: string, at: 'start' | 'end') => {
  assert.instanceOf(node, Text)
  node.textContent = at === 'start' ? `${text}${node.textContent}` : `${node.textContent}${text}`
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
}

const reference = (field: ComposerEditor) => field.querySelector('[data-token]')

describe('a reference in the composer is one atomic token', () => {
  it('a character typed right after the chip goes after a space; the chip stays', () => {
    const field = editor('see @Image1 ')
    const chip = reference(field)
    assert.isNotNull(chip)
    typeInto(field, chip?.nextSibling ?? null, 'x', 'start')
    assert.strictEqual(field.value, 'see @Image1 x ')
    assert.strictEqual(reference(field)?.getAttribute('data-token'), '@Image1')
  })

  it('a character typed right before the chip goes before a space; the chip stays', () => {
    const field = editor('see @Image1 ')
    const chip = reference(field)
    typeInto(field, chip?.previousSibling ?? null, 'x', 'end')
    assert.strictEqual(field.value, 'see x @Image1 ')
    assert.strictEqual(reference(field)?.getAttribute('data-token'), '@Image1')
  })

  it('Backspace on the space that keeps a word off the chip picks the chip instead of joining them', () => {
    const field = editor('see @Image1 x')
    field.focus()
    field.setSelectionRange(12, 12)
    const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' })
    field.dispatchEvent(event)
    assert.isTrue(event.defaultPrevented)
    assert.strictEqual(reference(field)?.getAttribute('data-picked'), '')
    assert.strictEqual(field.value, 'see @Image1 x')
  })
})

/**
 * Owner 2026-12-11: with a chip at the start of a line the caret could not be put left of it, so Backspace could not join
 * that line with the one above.
 */
describe('a reference that starts a line', () => {
  const lineStart = () => {
    const field = editor('first\n@Image1 next')
    field.focus()
    field.setSelectionRange(6, 6)
    return field
  }

  it('has a caret place left of it, which is no character of the draft', () => {
    const field = lineStart()
    assert.strictEqual(field.value, 'first\n@Image1 next')
    const selection = globalThis.getSelection()
    assert.strictEqual(selection?.anchorNode?.nextSibling, field.querySelector('[data-token]'), 'the caret sits right before the chip')
    assert.strictEqual(field.selectionStart, 6)
  })

  it('Backspace there joins the line with the one above, keeping the chip', () => {
    const field = lineStart()
    const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' })
    field.dispatchEvent(event)
    assert.isTrue(event.defaultPrevented)
    assert.strictEqual(field.value, 'first @Image1 next')
    assert.strictEqual(field.querySelector('[data-token]')?.getAttribute('data-token'), '@Image1')
  })

  it('Delete there picks the chip, and the next Delete removes it whole', () => {
    const field = lineStart()
    const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentForward' })
    field.dispatchEvent(event)
    assert.isTrue(event.defaultPrevented)
    assert.strictEqual(field.querySelector('[data-token]')?.getAttribute('data-picked'), '')
  })
})
// Owner 2026-12-12: the chip reads better with the mention's "@" as its prefix, as DSH draws it.
describe('a picture chip', () => {
  it('reads as a mention of the picture it names', () => {
    assert.strictEqual(editor('see @Image1 ').querySelector('[data-image-reference]')?.textContent, '@ Image 1')
  })
})
