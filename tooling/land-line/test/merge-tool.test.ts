import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { MergeTool } from '../merge-tool.ts'

/**
 * The two conflicts that refused landing lines on 2026-12-07 until a person resolved them: l-r44-header and main both
 * added to `plans/31-deferred.md` at the end of one section, and l-r49-files and main both moved a stamp in
 * `apps/web/artifacts/capture-stamps.json`. Each case is the shape of that conflict, cut to a few lines.
 */
const table = ['## Work hierarchy', '', '| Item | Status |', '| ---- | ------ |', '| Jira as a backend | DEFERRED |', '| Replay eval | DEFERRED |', '']

describe('unionAdditions', () => {
  it('keeps a row main added inside a table and a section the line added after it', () => {
    const main = [...table.slice(0, 5), '| The landing queue reads trailers | DECIDED |', ...table.slice(5)]
    const line = [...table.slice(0, 6), '', '## Thread header', '', '| Item | Status |', '| ---- | ------ |', '| Cost per bucket | DEFERRED |', '']
    const merged = MergeTool.unionAdditions({ base: table.join('\n'), main: main.join('\n'), line: line.join('\n') })
    assert.deepStrictEqual(
      Option.map(merged, text => text.split('\n')),
      Option.some([...main.slice(0, 7), '', '## Thread header', '', '| Item | Status |', '| ---- | ------ |', '| Cost per bucket | DEFERRED |', '']),
    )
  })

  it("reads a table main re-padded around a longer row as unchanged, and keeps main's padding", () => {
    const padded = [
      '## Work hierarchy',
      '',
      '| Item                             | Status   |',
      '| -------------------------------- | -------- |',
      '| Jira as a backend                | DEFERRED |',
    ]
    const main = [...padded, '| The landing queue reads trailers | DECIDED  |', '| Replay eval                      | DEFERRED |', '']
    const line = [...table.slice(0, 6), '', '## Thread header', '']
    assert.deepStrictEqual(
      MergeTool.unionAdditions({ base: table.join('\n'), main: main.join('\n'), line: line.join('\n') }),
      Option.some([...main.slice(0, 7), '', '## Thread header', ''].join('\n')),
    )
  })

  it("puts main's lines first where both added at the same spot, and an identical addition once", () => {
    const base = ['a', 'b', ''].join('\n')
    assert.deepStrictEqual(
      MergeTool.unionAdditions({ base, main: ['a', 'm', 'b', ''].join('\n'), line: ['a', 'l', 'b', ''].join('\n') }),
      Option.some(['a', 'm', 'l', 'b', ''].join('\n')),
    )
    assert.deepStrictEqual(
      MergeTool.unionAdditions({ base, main: ['a', 'x', 'b', ''].join('\n'), line: ['a', 'x', 'b', ''].join('\n') }),
      Option.some(['a', 'x', 'b', ''].join('\n')),
    )
  })

  it('applies edits to different lines, and refuses a change that meets the other side at the same spot', () => {
    const base = table.join('\n')
    const reword = (status: string) => table.map(text => (text === '| Replay eval | DEFERRED |' ? `| Replay eval | ${status} |` : text)).join('\n')
    const appended = [...table.slice(0, 6), '| More | OPEN |', ''].join('\n')
    assert.deepStrictEqual(
      MergeTool.unionAdditions({ base, main: reword('DONE'), line: appended }),
      Option.some([...table.slice(0, 5), '| Replay eval | DONE |', '| More | OPEN |', ''].join('\n')),
    )
    assert.isTrue(Option.isNone(MergeTool.unionAdditions({ base, main: reword('DONE'), line: reword('DECIDED') })))
    const before = [...table.slice(0, 5), '| Inserted | OPEN |', ...table.slice(5)].join('\n')
    assert.isTrue(Option.isNone(MergeTool.unionAdditions({ base, main: reword('DONE'), line: before })))
  })
})

describe('mergeStamps', () => {
  const json = (stamps: Record<string, string>) => `${JSON.stringify(stamps, null, 2)}\n`

  it('takes every stamp the line changed, keeps the ones only main moved, and sorts the keys', () => {
    const base = json({ 'scene:tools-core': 'b1', 'scene:ui-kit': 'b2', 'panel:old': 'b3' })
    const main = json({ 'scene:tools-core': 'b1', 'scene:ui-kit': 'm2', 'panel:old': 'b3', 'scene:main-new': 'm4' })
    const line = json({ 'scene:tools-core': 'l1', 'scene:ui-kit': 'b2', 'scene:line-new': 'l5' })
    assert.deepStrictEqual(
      MergeTool.mergeStamps({ base, main, line }),
      Option.some(json({ 'scene:line-new': 'l5', 'scene:main-new': 'm4', 'scene:tools-core': 'l1', 'scene:ui-kit': 'm2' })),
    )
  })

  it('refuses a side that is not a flat object of strings', () => {
    const stamps = json({ a: '1' })
    assert.isTrue(Option.isNone(MergeTool.mergeStamps({ base: stamps, main: stamps, line: '<<<<<<< conflict' })))
    assert.isTrue(Option.isNone(MergeTool.mergeStamps({ base: stamps, main: '{"a": 1}', line: stamps })))
  })
})

describe('resolverFor', () => {
  it('resolves plans and docs Markdown and the stamps file, nothing else', () => {
    assert.strictEqual(Option.getOrUndefined(MergeTool.resolverFor('plans/31-deferred.md')), MergeTool.unionAdditions)
    assert.strictEqual(Option.getOrUndefined(MergeTool.resolverFor('plans/work/open-work-2026-12-07.md')), MergeTool.unionAdditions)
    assert.strictEqual(Option.getOrUndefined(MergeTool.resolverFor('research/files-panel-2026-12-07.md')), MergeTool.unionAdditions)
    assert.strictEqual(Option.getOrUndefined(MergeTool.resolverFor('apps/web/artifacts/capture-stamps.json')), MergeTool.mergeStamps)
    for (const path of ['README.md', 'apps/web/README.md', 'plans/31-deferred.ts', 'apps/web/artifacts/capture-stamps/scene-a.json'])
      assert.isTrue(Option.isNone(MergeTool.resolverFor(path)), path)
  })
})
