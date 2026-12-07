import { assert, describe, it } from '@effect/vitest'
import { WorkstreamCheck } from '@maocode/workstream'

/**
 * `workstream.check` carries the ask rules too (WH30): a malformed ask line, a duplicated id and a `landed` ask whose
 * `rev:` is not an ancestor of trunk all fail the same command that guards the plans; a proven commit passes.
 */

const doc = (front: ReadonlyArray<string>, body: ReadonlyArray<string>) => ['---', ...front, '---', '# Asks', '', ...body].join('\n')
const ask = (line: string) => ({ path: 'plans/work/asks.md', text: doc(['work: workstream', 'id: ws102030'], [line]) })

const rules = (issues: ReadonlyArray<{ readonly rule: string; readonly path: string; readonly line: number }>) =>
  issues.map(issue => [issue.rule, issue.path, issue.line])

describe('WorkstreamCheck ask rules', () => {
  it('fails a landed ask whose commit is not proven an ancestor of trunk, and passes the proven one', () => {
    const landing = ask('- [ ] Ship asks ^b5e6h7j8 state:landed rev:aaaa0001')
    const notTrunk = WorkstreamCheck.run({ files: [landing], proven: new Set() })
    assert.deepStrictEqual(rules(notTrunk), [['landed-not-on-trunk', 'plans/work/asks.md', 7]])
    assert.match(notTrunk[0]?.message ?? '', /aaaa0001/u)
    assert.deepStrictEqual(WorkstreamCheck.run({ files: [landing], proven: new Set(['aaaa0001']) }), [])
    assert.deepStrictEqual(
      WorkstreamCheck.run({ files: [ask('- [ ] Ship asks ^b5e6h7j8 state:landed rev:aaaa0001,bbbb0002')], proven: new Set(['aaaa0001', 'bbbb0002']) }),
      [],
    )
  })

  it('skips the proof when the caller cannot read the change graph', () => {
    assert.deepStrictEqual(WorkstreamCheck.run({ files: [ask('- [ ] Ship asks ^b5e6h7j8 state:landed rev:aaaa0001')] }), [])
  })

  it('fails a duplicated id across an ask and an item, and a malformed ask', () => {
    const issues = WorkstreamCheck.run({
      files: [
        ask('- [ ] A asked row ^aaaa0001 state:open\n- [ ] A work item ^aaaa0001'),
        { path: 'plans/work/other.md', text: doc(['work: workstream', 'id: ws102030'], ['- [ ] Bad state ^bbbb0002 state:maybe']) },
      ],
    })
    assert.deepStrictEqual(rules(issues), [
      ['duplicate-id', 'plans/work/asks.md', 7],
      ['duplicate-id', 'plans/work/asks.md', 8],
      ['malformed', 'plans/work/other.md', 7],
    ])
    assert.match(issues[0]?.message ?? '', /aaaa0001/u)
  })

  it('names the revs a check must prove', () => {
    assert.deepStrictEqual(
      WorkstreamCheck.landedRevs([ask('- [ ] A ^b5e6h7j8 state:landed rev:aaaa0001,bbbb0002'), ask('- [ ] B ^c6f7g8h9 state:built rev:cccc0003')]),
      ['aaaa0001', 'bbbb0002'],
    )
  })
})
