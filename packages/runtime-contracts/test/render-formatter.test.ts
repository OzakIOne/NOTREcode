import { assert, describe, it } from '@effect/vitest'
import { renderOutput, renderedFromFormatter } from '../src/render.ts'

/**
 * A `Formatter` render spec (an operation whose rendering is `{ _tag: 'Formatter', operation }`) answers
 * `RenderFormatterOutput`, and every channel draws it through one function (plans/17 row EX1): the CLI's command table,
 * the TUI's rows and the web page's rendered command all read `lines` from `renderedFromFormatter`, while the shared
 * render engine hands the spec to its own formatter operation instead of drawing it as text.
 */
describe('a Formatter render spec', () => {
  it('draws the formatter operation’s lines, statuses kept', () => {
    const rendered = renderedFromFormatter({
      lines: [
        { status: false, text: 'thread-1  first' },
        { status: true, text: 'thread-2  second' },
      ],
    })
    assert.deepStrictEqual(rendered.lines, [
      { status: false, text: 'thread-1  first' },
      { status: true, text: 'thread-2  second' },
    ])
    assert.isUndefined(rendered.table)
    assert.deepStrictEqual(rendered.after, [])
  })

  it('keeps an empty answer empty instead of inventing a line', () => {
    assert.deepStrictEqual(renderedFromFormatter({ lines: [] }), { lines: [], table: undefined, after: [] })
  })

  it('is left to its own operation by the engine, which draws a text or table spec itself', () => {
    const formatter = { _tag: 'Formatter', operation: 'threads.list.render' } as const
    assert.isUndefined(renderOutput({ spec: formatter, output: [{ id: 'thread-1' }] }))
  })
})
