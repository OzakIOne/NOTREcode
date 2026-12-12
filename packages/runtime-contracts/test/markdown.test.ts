import { assert, describe, it } from '@effect/vitest'
import { parseBlocks } from '../src/markdown.ts'

/** The one block parser both surfaces draw from: the web's tables and list-item blocks, the TUI's rows (plans/17 MD1). */
describe('markdown blocks', () => {
  it('parses a GFM table into its header, alignment and rows', () => {
    assert.deepStrictEqual(parseBlocks('| Name | Count |\n| :--- | ---: |\n| `a` | 1 |\n| b | 2 |'), [
      {
        _tag: 'Table',
        header: ['Name', 'Count'],
        align: ['left', 'right'],
        rows: [
          ['`a`', '1'],
          ['b', '2'],
        ],
      },
    ])
  })

  it('keeps a table a list item indented under it as that item’s blocks', () => {
    const blocks = parseBlocks('- summary\n  | Name | Count |\n  | --- | --- |\n  | a | 1 |\n- next')
    const list = blocks[0]
    assert.strictEqual(list?._tag, 'List')
    if (list?._tag !== 'List') throw new Error('expected a list')
    const first = list.items[0]
    assert.deepStrictEqual(first?.blocks, [
      { _tag: 'Paragraph', text: 'summary' },
      { _tag: 'Table', header: ['Name', 'Count'], align: ['left', 'left'], rows: [['a', '1']] },
    ])
    assert.deepStrictEqual(first?.nested, [])
  })

  it('keeps nested lists as their own lists under their item, each level counting from its own first number', () => {
    assert.deepStrictEqual(parseBlocks('- a\n  1. one\n  2. two\n- b'), [
      {
        _tag: 'List',
        ordered: false,
        items: [
          {
            text: 'a',
            nested: [
              {
                _tag: 'List',
                ordered: true,
                items: [
                  { text: 'one', nested: [] },
                  { text: 'two', nested: [] },
                ],
              },
            ],
          },
          { text: 'b', nested: [] },
        ],
      },
    ])
  })

  it('marks an unclosed fence open, so a diagram waits for its closing fence', () => {
    assert.deepStrictEqual(parseBlocks('```sh\necho hi'), [{ _tag: 'Code', language: 'sh', text: 'echo hi', open: true }])
  })
})
