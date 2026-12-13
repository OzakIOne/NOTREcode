import type { Caret } from '../../src/ui/composer-cursors.ts'
import { createCursorOverlay } from '../../src/ui/cursor-overlay.ts'

/**
 * Drives the caret overlay inside a real Chromium page, mounted on a standalone field: the browser test runner is
 * Node-only, and caret geometry only exists once the engine has laid the field out. The page imports this module by URL
 * (`/@fs/…`), so it stays free of `node:` imports and of anything the page does not load.
 *
 * It proves what happy-dom cannot: the hidden mirror copies the field's own font, padding and wrapping, so a caret sits
 * on the right line and moves right as the offset grows; and the overlay keeps one labelled element per session.
 */

const failures: Array<string> = []

const expect = (condition: boolean, message: string): void => {
  if (!condition) failures.push(message)
}

const number = (value: string): number => Number.parseFloat(value)

const field = (): HTMLTextAreaElement => {
  const element = document.createElement('textarea')
  Object.assign(element.style, {
    position: 'fixed',
    left: '24px',
    top: '24px',
    width: '180px',
    height: '120px',
    padding: '8px',
    border: '2px solid',
    boxSizing: 'border-box',
    font: '14px/20px monospace',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflow: 'hidden',
    resize: 'none',
  })
  document.body.append(element)
  return element
}

const caretAt = (index: number, session: string): Caret => ({ participant: { id: 'bob', kind: 'human' }, session, at: 1, index })

export const run = async (): Promise<ReadonlyArray<string>> => {
  const text = field()
  text.value = 'hello world'
  text.setSelectionRange(11, 11)

  // A standalone container, as the composer's H1 div is: the overlay styles and fills it.
  const container = document.createElement('div')
  document.body.append(container)

  const overlay = createCursorOverlay({
    field: text,
    container,
    profileOf: id => (id === 'bob' ? { name: 'Bob', color: 'green' } : undefined),
  })
  overlay.render([caretAt(0, 'start'), caretAt(5, 'middle'), caretAt(11, 'end')])

  const drawn = [...container.querySelectorAll<HTMLElement>('[data-cursor-participant="bob"]')]
  expect(drawn.length === 3, `three sessions draw three carets, got ${drawn.length}`)
  for (const caret of drawn) {
    expect(caret.querySelector('[data-cursor-label]')?.textContent === 'Bob', 'each caret is labelled with the name from participants.resolve')
    expect(number(caret.style.height) > 0, 'each caret has a measured height')
  }

  const rect = text.getBoundingClientRect()
  const lefts = drawn.map(caret => number(caret.style.left))
  const tops = drawn.map(caret => number(caret.style.top))
  const [start, middle, end] = [lefts.at(0) ?? Number.NaN, lefts.at(1) ?? Number.NaN, lefts.at(2) ?? Number.NaN]
  expect(start < middle && middle < end, `the caret moves right with the offset, got ${JSON.stringify(lefts)}`)
  expect(
    tops.every(top => top >= rect.top && top <= rect.bottom),
    `every caret sits inside the field, got ${JSON.stringify(tops)}`,
  )
  expect(start >= rect.left - 1 && end <= rect.right, `every caret sits between the field's edges, got ${JSON.stringify(lefts)}`)

  // The field wraps, so an offset on a later line is lower on the page: the mirror copies the field's own wrapping.
  text.value = 'abcdefghijklmnopqrstuvwxyz'
  text.setSelectionRange(0, 0)
  overlay.render([caretAt(0, 'first-line'), caretAt(25, 'later-line')])
  const wrapped = [...container.querySelectorAll<HTMLElement>('[data-cursor-participant="bob"]')].map(caret => number(caret.style.top))
  expect((wrapped.at(1) ?? Number.NaN) > (wrapped.at(0) ?? Number.NaN), `a wrapped offset is on a lower line, got ${JSON.stringify(wrapped)}`)

  // One element per participant and session: re-rendering the same session moves it, it does not add one.
  overlay.render([caretAt(0, 'start'), caretAt(11, 'end')])
  expect(container.querySelectorAll('[data-cursor-participant]').length === 2, 'a removed session loses exactly its caret')
  overlay.render([])
  expect(container.querySelectorAll('[data-cursor-participant]').length === 0, 'an empty set draws nothing')

  overlay.destroy()
  expect(container.querySelectorAll('[data-cursor-participant]').length === 0, 'destroy leaves no caret behind')
  container.remove()
  text.remove()
  return failures
}
