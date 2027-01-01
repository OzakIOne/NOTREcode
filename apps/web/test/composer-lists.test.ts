// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'
import { MarkdownLists } from '@notrecode/threads/web/markdown-lists'

/**
 * Shift+Enter inside a Markdown list item continues the list (dshfiles' composer, Slack): the same marker on the next
 * line, an ordered one counting up, a task one unchecked; Shift+Enter on an empty item ends the list. Plain Enter always
 * reaches the Send binding.
 */

/** The draft after Enter at `|` in `marked`, or `null` when Enter is left to the Send binding. */
const enter = (marked: string): string | null => {
  const at = marked.indexOf('|')
  const value = marked.replace('|', '')
  const edit = MarkdownLists.enter({ value, start: at, end: at })
  if (edit === null) return null
  const next = `${value.slice(0, edit.start)}${edit.text}${value.slice(edit.end)}`
  const caret = edit.start + edit.text.length
  return `${next.slice(0, caret)}|${next.slice(caret)}`
}

describe('Markdown list continuation', () => {
  it('continues each bullet kind with the same marker and indentation', () => {
    assert.strictEqual(enter('- milk|'), '- milk\n- |')
    assert.strictEqual(enter('* milk|'), '* milk\n* |')
    assert.strictEqual(enter('+ milk|'), '+ milk\n+ |')
    assert.strictEqual(enter('notes\n  - nested|'), 'notes\n  - nested\n  - |')
  })

  it('counts an ordered list up, keeping its delimiter', () => {
    assert.strictEqual(enter('1. first|'), '1. first\n2. |')
    assert.strictEqual(enter('1. first\n9. ninth|'), '1. first\n9. ninth\n10. |')
    assert.strictEqual(enter('3) third|'), '3) third\n4) |')
  })

  it('continues a task list with an unchecked box, a checked one included', () => {
    assert.strictEqual(enter('- [ ] write the test|'), '- [ ] write the test\n- [ ] |')
    assert.strictEqual(enter('- [x] done|'), '- [x] done\n- [ ] |')
  })

  it('splits an item at a caret in its middle, and continues an item that is not the last line', () => {
    assert.strictEqual(enter('- milk| and eggs'), '- milk\n- | and eggs')
    assert.strictEqual(enter('- one|\n- two'), '- one\n- |\n- two')
  })

  it('ends the list on an empty item: the marker goes and the line stays', () => {
    assert.strictEqual(enter('- milk\n- |'), '- milk\n|')
    assert.strictEqual(enter('1. first\n2. |'), '1. first\n|')
    assert.strictEqual(enter('- [ ] a\n- [ ] |'), '- [ ] a\n|')
    assert.strictEqual(enter('- a\n  - |\n- b'), '- a\n|\n- b')
  })

  it('leaves Enter to the Send binding outside a list item', () => {
    assert.isNull(enter('hello|'))
    assert.isNull(enter('- a\nplain line|'))
    assert.isNull(enter('-dash without a space|'))
    assert.isNull(enter('**bold** text|'))
    assert.isNull(enter('---|'))
    // Before the marker or inside it, Enter is not editing the item's text.
    assert.isNull(enter('|- milk'))
    assert.isNull(enter('-| milk'))
  })

  it('leaves a selection to the Send binding', () => {
    assert.isNull(MarkdownLists.enter({ value: '- milk', start: 2, end: 6 }))
  })
})

/** A focused editor holding `value` with the caret at `caret`. */
const editorWith = (value: string, caret: number): ComposerEditor => {
  defineComposerEditor()
  const created = document.createElement(ComposerEditor.tag)
  assert.instanceOf(created, ComposerEditor)
  const field = document.body.appendChild(created)
  field.value = value
  field.focus()
  field.setSelectionRange(caret, caret)
  return field
}

/** Presses `key` on the field as a person would: whether the page's own keydown listeners still saw it, and the draft it reported. */
const press = (field: ComposerEditor, init: KeyboardEventInit) => {
  let reachedSend = false
  const send = () => (reachedSend = true)
  field.addEventListener('keydown', send)
  let drafted: string | undefined
  const onDrafted = (event: Event) => (drafted = event instanceof CustomEvent ? String(event.detail.value) : undefined)
  field.addEventListener(ComposerEditor.drafted, onDrafted)
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  field.dispatchEvent(event)
  field.removeEventListener('keydown', send)
  field.removeEventListener(ComposerEditor.drafted, onDrafted)
  return { reachedSend, prevented: event.defaultPrevented, drafted }
}

describe("the composer's editor applies list continuation on Shift+Enter", () => {
  // Owner 2026-12-11: Enter on a `- ` line added a bullet instead of sending; dshfiles' composer sends on Enter, always.
  it('plain Enter on a list item reaches the Send binding and leaves the draft alone', () => {
    const field = editorWith('- milk', 6)
    assert.deepStrictEqual(press(field, { key: 'Enter' }), { reachedSend: true, prevented: false, drafted: undefined })
    assert.strictEqual(field.value, '- milk')
    field.remove()
  })

  it('Shift+Enter at the end of a list item continues it, reports the draft and never reaches Send', () => {
    const field = editorWith('- milk', 6)
    const pressed = press(field, { key: 'Enter', shiftKey: true })
    assert.isFalse(pressed.reachedSend)
    assert.isTrue(pressed.prevented)
    assert.strictEqual(field.value, '- milk\n- ')
    assert.strictEqual(pressed.drafted, '- milk\n- ')
    assert.strictEqual(field.selectionStart, 9)
    field.remove()
  })

  it('one Undo restores the item and its split point, and Redo restores the continued marker', () => {
    for (const [marker, next] of [
      ['- ', '- '],
      ['* ', '* '],
      ['+ ', '+ '],
      ['9. ', '10. '],
      ['1) ', '2) '],
      ['- [x] ', '- [ ] '],
    ] as const) {
      const before = `${marker}milk`
      const after = `${before}\n${next}`
      const field = editorWith(`${before}bread`, before.length)
      press(field, { key: 'Enter', shiftKey: true })
      assert.strictEqual(field.value, `${after}bread`)
      const undo = press(field, { key: 'z', ctrlKey: true })
      assert.strictEqual(undo.drafted, `${before}bread`)
      assert.strictEqual(field.selectionStart, before.length)
      assert.strictEqual(field.selectionEnd, before.length)
      const redo = press(field, { key: 'z', ctrlKey: true, shiftKey: true })
      assert.strictEqual(redo.drafted, `${after}bread`)
      assert.strictEqual(field.selectionStart, after.length)
      field.remove()
    }
  })

  it('Shift+Enter on an empty item ends the list', () => {
    const field = editorWith('1. one\n2. ', 10)
    const pressed = press(field, { key: 'Enter', shiftKey: true })
    assert.isFalse(pressed.reachedSend)
    assert.strictEqual(field.value, '1. one\n')
    field.remove()
  })

  // Owner 2026-12-23: Shift+Enter twice after a `-` put the caret back at the start of the draft. Chromium's own
  // `insertText` of nothing removes the marker and leaves the caret at the end of the line above, as `execCommand` does here.
  it('ending a list leaves the caret on the line the marker stood on, whatever the browser does with its own deletion', () => {
    const chromium = (_command: string, _ui?: boolean, text?: string) => {
      const selection = globalThis.getSelection()
      const node = selection?.anchorNode
      if (text !== '' || !(node instanceof Text) || selection === null) return false
      const start = Math.min(selection.anchorOffset, selection.focusOffset)
      node.textContent = `${node.data.slice(0, start)}${node.data.slice(Math.max(selection.anchorOffset, selection.focusOffset))}`
      selection.collapse(node, start - 1)
      node.parentElement?.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' }))
      return true
    }
    Object.defineProperty(document, 'execCommand', { configurable: true, value: chromium })
    try {
      for (const [draft, line] of [
        ['- a\n- ', 4],
        ['\n- ', 1],
      ] as const) {
        const field = editorWith(draft, draft.length)
        press(field, { key: 'Enter', shiftKey: true })
        assert.strictEqual(field.value, draft.slice(0, line))
        assert.strictEqual(field.selectionStart, line)
        press(field, { key: 'z', metaKey: true })
        assert.strictEqual(field.value, draft, 'one Undo brings the marker back')
        field.remove()
      }
    } finally {
      Reflect.deleteProperty(document, 'execCommand')
    }
  })

  it('Shift+Enter outside a list and Mod+Enter in one reach the key bindings unchanged', () => {
    const plain = editorWith('hello', 5)
    assert.deepStrictEqual(press(plain, { key: 'Enter', shiftKey: true }), { reachedSend: true, prevented: false, drafted: undefined })
    assert.strictEqual(plain.value, 'hello')
    plain.remove()
    const list = editorWith('- milk', 6)
    assert.isTrue(press(list, { key: 'Enter', metaKey: true }).reachedSend)
    assert.isTrue(press(list, { key: 'Enter', ctrlKey: true }).reachedSend)
    assert.strictEqual(list.value, '- milk')
    list.remove()
  })

  it('a recalled message and an open `@` list keep Shift+Enter for themselves', () => {
    const recalled = editorWith('- earlier', 9)
    recalled.recalling = true
    assert.isTrue(press(recalled, { key: 'Enter', shiftKey: true }).reachedSend)
    recalled.remove()
    const completing = editorWith('- see @', 7)
    completing.setAttribute('aria-expanded', 'true')
    assert.isTrue(press(completing, { key: 'Enter', shiftKey: true }).reachedSend)
    completing.remove()
  })
})
