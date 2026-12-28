import { assert, describe, it } from '@effect/vitest'
import { LeadNotice } from '../lead-notice.ts'
import { SystemProject } from '../system-project.ts'
import { SystemDeferred } from '../system-deferred.ts'

const sha = (letter: string) => letter.repeat(40)

describe('SystemDeferred', () => {
  it('reads the list a gate leaves and writes it back, without lines it does not know', () => {
    const list = SystemDeferred.parse(
      sha('a'),
      'branch\tline/a\nown\ta.test.ts\nreached\tb.test.ts\t2\nnear\tc.test.ts\t1\t2026-12-27\nnonsense\nother\td.test.ts\n',
    )
    assert.deepStrictEqual(list, {
      sha: sha('a'),
      branches: ['line/a'],
      files: [
        { kind: 'own', file: 'a.test.ts', stops: 0, leftOver: '' },
        { kind: 'reached', file: 'b.test.ts', stops: 2, leftOver: '' },
        { kind: 'near', file: 'c.test.ts', stops: 1, leftOver: '2026-12-27' },
      ],
    })
    assert.deepStrictEqual(SystemDeferred.parse(sha('a'), SystemDeferred.format(list)), list)
  })

  it('runs a file a day left over first, before a newer one of any kind, and marks what a limit left over', () => {
    const list = SystemDeferred.parse(sha('a'), 'own\tnew.test.ts\t0\nreached\tleft.test.ts\t0\t2026-12-27\n')
    assert.deepStrictEqual(SystemDeferred.queue([list]), ['left.test.ts', 'new.test.ts'])
    assert.deepStrictEqual(
      SystemDeferred.leftOver([list], ['new.test.ts'], '2026-12-28').flatMap(each => each.files.map(entry => entry.leftOver)),
      ['2026-12-28', '2026-12-27'],
    )
  })

  it('queues each file once: the least interrupted first, then the ones a line changed itself', () => {
    const lists = [
      SystemDeferred.parse(sha('a'), 'reached\tr.test.ts\ncut\tc.test.ts\nown\tlong.test.ts\t1\n'),
      SystemDeferred.parse(sha('b'), 'own\tr.test.ts\nown\to.test.ts\n'),
    ]
    assert.deepStrictEqual(SystemDeferred.queue(lists), ['r.test.ts', 'o.test.ts', 'c.test.ts', 'long.test.ts'])
  })

  it('takes a file off its list only when it ran to its end, and counts an interruption', () => {
    const report = SystemDeferred.report('install noise\nDEFERRED\tdone\ta.test.ts\t12\nDEFERRED\tstopped\tgate\tb.test.ts\nDEFERRED\tend\n')
    assert.deepStrictEqual(report, {
      done: ['a.test.ts'],
      cached: [],
      reds: [],
      flaky: [],
      spent: 0,
      overLimit: [],
      notRun: [],
      interrupted: 'b.test.ts',
      ended: true,
    })
    const left = SystemDeferred.after(SystemDeferred.parse(sha('a'), 'own\ta.test.ts\nown\tb.test.ts\nown\tc.test.ts\n'), { ...report, cached: [] })
    assert.deepStrictEqual(
      left.files.map(entry => [entry.file, entry.stops]),
      [
        ['b.test.ts', 1],
        ['c.test.ts', 0],
      ],
    )
  })

  it('says a run whose last line is missing did not end', () => {
    assert.isFalse(SystemDeferred.report('DEFERRED\tdone\ta.test.ts\t12\n').ended)
    assert.isUndefined(SystemDeferred.report('DEFERRED\tstopped\ttime\nDEFERRED\tend\n').interrupted)
  })

  it('judges a file that ran by this run alone and keeps the reds of every other file', () => {
    const report = { done: ['a.test.ts', 'b.test.ts'], cached: [], reds: [{ file: 'b.test.ts', id: 'b.test.ts > new' }], notRun: [] }
    assert.deepStrictEqual(SystemDeferred.reds({ before: ['a.test.ts > old', 'b.test.ts > old', 'c.test.ts > old'], report }), [
      'b.test.ts > new',
      'c.test.ts > old',
    ])
  })

  it('takes a file no project runs off its list and out of the reds', () => {
    const report = SystemDeferred.report('DEFERRED\tnot-run\ta.test.ts\tquarantined\nDEFERRED\tend\n')
    assert.deepStrictEqual(report.notRun, [{ file: 'a.test.ts', why: 'quarantined' }])
    assert.deepStrictEqual(SystemDeferred.after(SystemDeferred.parse(sha('a'), 'own\ta.test.ts\n'), report).files, [])
    assert.deepStrictEqual(SystemDeferred.reds({ before: ['a.test.ts', 'b.test.ts > old'], report }), ['b.test.ts > old'])
  })

  it('names the setting that leaves a lander out of the after-push run by the same name rule, and none when none does', () => {
    const exclusion = (name: string) => SystemDeferred.exclusion({ name, never: 'emi', mainCheckDeferredNever: 'box slow', spare: 'spare' })
    assert.deepStrictEqual(
      [exclusion('emi'), exclusion('emi-wsl'), exclusion('box'), exclusion('slow-1'), exclusion('spare'), exclusion('m1'), exclusion('emilia')],
      ['never=', 'never=', 'main_check_deferred_never=', 'main_check_deferred_never=', 'spare=', undefined, undefined],
    )
  })
})

describe('LeadNotice', () => {
  it('mails a NOTREcode address through notre and any other lead through dshx', () => {
    assert.deepStrictEqual(LeadNotice.leads(' thread:abc  lead-b '), ['thread:abc', 'lead-b'])
    assert.deepStrictEqual(LeadNotice.command({ lead: 'thread:abc', principal: 'main-check', message: 'red' }), [
      'notre',
      ['agents', 'send', '--remote', '--to', 'thread:abc', '--body', 'red'],
    ])
    assert.deepStrictEqual(LeadNotice.command({ lead: 'lead-b', principal: 'main-check', message: 'red' }), [
      'dshx',
      ['comm', 'send', '--quiet', '--principal', 'main-check', 'lead-b', 'red'],
    ])
  })
})

it('runs the exact mixed cut before older deferred work and removes completed files', () => {
  const list = SystemDeferred.parse(sha('a'), 'reached\told.system.test.ts\nunit\tlost.test.ts\ncut\tlate.system.test.ts\nunit\tlost.test.ts\n')
  assert.deepStrictEqual(SystemDeferred.queue([list]), ['late.system.test.ts', 'lost.test.ts', 'old.system.test.ts'])
  assert.deepStrictEqual(
    SystemDeferred.queue([list]).map(file => SystemProject.deferred(file, new Set())),
    ['system', 'unit', 'system'],
  )
  assert.strictEqual(SystemProject.deferred('lost.test.ts', new Set(['lost.test.ts'])), 'quarantine')
  const rest = SystemDeferred.after(list, { cached: [], done: ['lost.test.ts', 'late.system.test.ts'], interrupted: undefined, notRun: [] })
  assert.deepStrictEqual(SystemDeferred.queue([rest]), ['old.system.test.ts'])
})

it('keeps own, cut, near, unit and reached in that order, and removes a file served from a stored pass', () => {
  assert.deepStrictEqual([...SystemDeferred.kinds], ['own', 'cut', 'near', 'unit', 'reached'])
  const list = SystemDeferred.parse(sha('a'), 'reached\tr.system.test.ts\nunit\tu.test.ts\nnear\tn.test.ts\ncut\tc.system.test.ts\nown\to.system.test.ts\n')
  assert.deepStrictEqual(SystemDeferred.queue([list]), ['o.system.test.ts', 'c.system.test.ts', 'n.test.ts', 'u.test.ts', 'r.system.test.ts'])
  const parsed = SystemDeferred.report('DEFERRED\tcached\tn.test.ts\nDEFERRED\tspent\tn.test.ts\t12\nDEFERRED\tover-limit\tu.test.ts\t9\nDEFERRED\tend\n')
  assert.deepStrictEqual([parsed.cached, parsed.spent, parsed.overLimit], [['n.test.ts'], 12, ['u.test.ts']])
  assert.deepStrictEqual(
    SystemDeferred.after(list, parsed).files.map(entry => entry.file),
    ['r.system.test.ts', 'u.test.ts', 'c.system.test.ts', 'o.system.test.ts'],
  )
})
