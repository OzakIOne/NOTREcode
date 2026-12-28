import { assert, describe, it } from '@effect/vitest'
import { WorkstreamCheck, WorkstreamMarkdown } from '@notrecode/workstream'

/**
 * The markdown is typed and checked (owner follow-up 2026-12-07): front matter and checklist lines decode through Effect
 * Schema, and `WorkstreamCheck.run` fails on a malformed file, a duplicated or unknown id and a dangling reference, the
 * same rules `node --run plans:check` and `workstream.check` apply.
 */

const doc = (front: ReadonlyArray<string>, body: ReadonlyArray<string> = []) => ['---', ...front, '---', '# Title', '', ...body].join('\n')

const stream = { path: 'plans/work/web.md', text: doc(['work: workstream', 'id: ws000001']) }
const phase = { path: 'plans/work/web-1.md', text: doc(['work: phase', 'id: ph000001', 'workstream: ws000001']) }
const plan = (body: ReadonlyArray<string>, extra: ReadonlyArray<string> = ['phases: [ph000001]']) => ({
  path: 'plans/work/files.md',
  text: doc(['work: plan', 'id: pn000001', 'workstream: ws000001', ...extra], body),
})

const rules = (issues: ReadonlyArray<{ readonly rule: string; readonly path: string; readonly line: number }>) =>
  issues.map(issue => [issue.rule, issue.path, issue.line])

describe('WorkstreamMarkdown.read', () => {
  it('tells a work file, a file that is not one and a malformed one apart', () => {
    assert.strictEqual(WorkstreamMarkdown.read({ path: 'README.md', text: '# Readme\n- [ ] a' })._tag, 'NotWork')
    assert.strictEqual(WorkstreamMarkdown.read(plan(['- [ ] A ^aaaa0001']))._tag, 'Work')
    const unknownKey = WorkstreamMarkdown.read({ path: 'x.md', text: doc(['work: plan', 'id: pn000001', 'workstream: ws000001', 'owner: me']) })
    assert.strictEqual(unknownKey._tag, 'Malformed')
    const badKind = WorkstreamMarkdown.read({ path: 'x.md', text: doc(['work: epic', 'id: pn000001']) })
    assert.strictEqual(badKind._tag, 'Malformed')
    const phasesOnPhase = WorkstreamMarkdown.read({ path: 'x.md', text: doc(['work: phase', 'id: ph000002', 'workstream: ws000001', 'phases: [ph000001]']) })
    assert.strictEqual(phasesOnPhase._tag, 'Malformed')
  })

  it('refuses a checklist line whose id mark is not an id, or that carries two', () => {
    const read = WorkstreamMarkdown.read(plan(['- [ ] Fine ^aaaa0001', '- [ ] Bad ^NOPE', '- [ ] Twice ^aaaa0002 ^aaaa0003']))
    assert.strictEqual(read._tag, 'Malformed')
    if (read._tag !== 'Malformed') return
    assert.deepStrictEqual(
      read.issues.map(issue => issue.line),
      [10, 11],
    )
  })
})

describe('WorkstreamCheck.run', () => {
  it('accepts Work-Done for a wrapped item whose last words carry its id', () => {
    const file = plan(['- [ ] Send the changes', '      after ^aaaa0001 is ready. ^bbbb0002'], [])
    const revisions = [{ commit: 'c1', description: 'feat: send\n\nWork-Done: bbbb0002\nChangelog: none' }]
    assert.deepStrictEqual(WorkstreamCheck.run({ files: [stream, file], revisions }), [])
    const item = WorkstreamMarkdown.parse(file)?.items[0]
    assert.strictEqual(item?.body, 'after ^aaaa0001 is ready.')
    assert.strictEqual(item?.line, 8)
  })

  it('passes a well-formed tree', () => {
    assert.deepStrictEqual(WorkstreamCheck.run({ files: [stream, phase, plan(['- [ ] A ^aaaa0001'])] }), [])
  })

  it('fails on ids in a file without the header of a work file, and leaves a fenced example alone', () => {
    const loose = { path: 'plans/work/loose.md', text: ['# Loose', '', '- [ ] Zoom ^aaaa0001', '- [ ] Pan ^aaaa0002 state:open'].join('\n') }
    const example = { path: 'plans/work/format.md', text: ['# Format', '```md', '- [ ] Zoom ^aaaa0003', '```', '- [ ] no id'].join('\n') }
    assert.deepStrictEqual(rules(WorkstreamCheck.run({ files: [stream, loose, example] })), [['ids-without-header', 'plans/work/loose.md', 3]])
  })

  it('fails on duplicated ids, dangling references, a phase of another workstream and a malformed file, in a fixed order', () => {
    const other = { path: 'plans/work/ops.md', text: doc(['work: workstream', 'id: ws000002'], ['- [ ] A again ^aaaa0001']) }
    const foreignPhase = { path: 'plans/work/ops-1.md', text: doc(['work: phase', 'id: ph000009', 'workstream: ws000002']) }
    const issues = WorkstreamCheck.run({
      files: [
        plan(['- [ ] A ^aaaa0001'], ['phases: [ph000001, ph000404, ph000009]']),
        other,
        stream,
        phase,
        foreignPhase,
        { path: 'plans/work/lost.md', text: doc(['work: plan', 'id: pn000002', 'workstream: ws000404']) },
        { path: 'plans/work/broken.md', text: doc(['work: plan', 'id: oops']) },
      ],
    })
    assert.deepStrictEqual(rules(issues), [
      ['malformed', 'plans/work/broken.md', 1],
      ['dangling-phase', 'plans/work/files.md', 1],
      ['phase-in-another-workstream', 'plans/work/files.md', 1],
      ['duplicate-id', 'plans/work/files.md', 9],
      ['dangling-workstream', 'plans/work/lost.md', 1],
      ['duplicate-id', 'plans/work/ops.md', 7],
    ])
    assert.match(issues[1]?.message ?? '', /ph000404/u)
  })

  it('fails on a landed or landing revision that names an id no work file holds', () => {
    const issues = WorkstreamCheck.run({
      files: [stream, plan(['- [ ] A ^aaaa0001'], [])],
      revisions: [
        { commit: 'c1', description: 'feat\n\nWork-Done: aaaa0001\nChangelog: none' },
        { commit: 'c2', description: 'feat\n\nWork-Item: zzzz0009\nChangelog: none' },
      ],
    })
    assert.deepStrictEqual(
      issues.map(issue => [issue.rule, issue.path]),
      [['unknown-id', 'revision c2']],
    )
  })
})

const linked = (path: string, front: ReadonlyArray<string>, body: ReadonlyArray<string> = []) => ({ path, text: doc(front, body) })

const planLinked = (repo: string, number: number, id: string | null, extra: ReadonlyArray<string> = []) =>
  linked(`plans/work/linked-${number}.md`, [
    'work: plan',
    'id: pn000003',
    'workstream: ws000001',
    'links:',
    '  github:',
    `    repo: ${repo}`,
    `    number: ${number}`,
    ...(id === null ? [] : [`    id: ${id}`]),
    ...extra,
  ])

const phaseLinked = (number: number) =>
  linked('plans/work/linked-phase.md', [
    'work: phase',
    'id: ph000003',
    'workstream: ws000001',
    'links:',
    '  github:',
    '    repo: astahmer/NOTREcode',
    `    number: ${number}`,
    '    id: I_kwDOphase',
  ])

describe('WorkstreamMarkdown.read on front-matter links (B2)', () => {
  it('decodes a plan linked to its issue and a phase linked to its milestone, with the tracker ids', () => {
    const plan = WorkstreamMarkdown.read(planLinked('astahmer/NOTREcode', 182, 'I_kwDOissue'))
    assert.strictEqual(plan._tag, 'Work')
    if (plan._tag !== 'Work') return
    assert.deepStrictEqual(plan.file.links, { github: { repo: 'astahmer/NOTREcode', number: 182, id: 'I_kwDOissue' } })
    const phase = WorkstreamMarkdown.read(phaseLinked(7))
    assert.strictEqual(phase._tag, 'Work')
    if (phase._tag !== 'Work') return
    assert.deepStrictEqual(phase.file.links, { github: { repo: 'astahmer/NOTREcode', number: 7, id: 'I_kwDOphase' } })
  })

  it('reads both trackers at once, and a file with no links block as carrying none', () => {
    const both = WorkstreamMarkdown.read(
      linked('plans/work/both.md', [
        'work: plan',
        'id: pn000004',
        'workstream: ws000001',
        'links:',
        '  github:',
        '    repo: astahmer/NOTREcode',
        '    number: 12',
        '    id: I_kwDO12',
        '  linear:',
        '    team: ENG',
        '    issue: ENG-12',
        '    id: 3f2a9c1e',
      ]),
    )
    assert.strictEqual(both._tag, 'Work')
    if (both._tag !== 'Work') return
    assert.deepStrictEqual(both.file.links, {
      github: { repo: 'astahmer/NOTREcode', number: 12, id: 'I_kwDO12' },
      linear: { team: 'ENG', issue: 'ENG-12', id: '3f2a9c1e' },
    })
    const none = WorkstreamMarkdown.read(plan(['- [ ] A ^aaaa0001']))
    assert.strictEqual(none._tag, 'Work')
    if (none._tag !== 'Work') return
    assert.isNull(none.file.links)
  })

  it('refuses a links block it cannot read, naming the line', () => {
    const noRepo = WorkstreamMarkdown.read(
      linked('plans/work/bad.md', ['work: plan', 'id: pn000005', 'workstream: ws000001', 'links:', '  github:', '    number: 12']),
    )
    assert.strictEqual(noRepo._tag, 'Malformed')
    const scalar = WorkstreamMarkdown.read(linked('plans/work/bad2.md', ['work: plan', 'id: pn000006', 'workstream: ws000001', 'links: none']))
    assert.strictEqual(scalar._tag, 'Malformed')
    const unknownBackend = WorkstreamMarkdown.read(
      linked('plans/work/bad3.md', ['work: plan', 'id: pn000007', 'workstream: ws000001', 'links:', '  jira:', '    key: ABC-1']),
    )
    assert.strictEqual(unknownBackend._tag, 'Malformed')
  })
})

describe('WorkstreamCheck.run on the front-matter links (B2)', () => {
  it('passes a phase linked to a milestone and a plan linked to an issue, even at the same number', () => {
    assert.deepStrictEqual(WorkstreamCheck.run({ files: [stream, phaseLinked(7), planLinked('astahmer/NOTREcode', 7, 'I_kwDOissue')] }), [])
  })

  it('fails a link with no tracker id, on the file that carries it', () => {
    const issues = WorkstreamCheck.run({ files: [stream, planLinked('astahmer/NOTREcode', 182, null)] })
    assert.deepStrictEqual(rules(issues), [['bad-link', 'plans/work/linked-182.md', 1]])
    assert.match(issues[0]?.message ?? '', /astahmer\/NOTREcode#182/u)
    assert.match(issues[0]?.message ?? '', /immutable/u)
  })

  it('fails an issue two plans link, and never a milestone and an issue that share a number', () => {
    const issues = WorkstreamCheck.run({
      files: [
        stream,
        planLinked('astahmer/NOTREcode', 182, 'I_kwDOissue'),
        linked('plans/work/linked-other.md', [
          'work: plan',
          'id: pn000009',
          'workstream: ws000001',
          'links:',
          '  github:',
          '    repo: astahmer/NOTREcode',
          '    number: 182',
          '    id: I_kwDOissue',
        ]),
      ],
    })
    assert.deepStrictEqual(rules(issues), [
      ['bad-link', 'plans/work/linked-182.md', 1],
      ['bad-link', 'plans/work/linked-other.md', 1],
    ])
  })
})

describe('WorkstreamCheck.run on the Changelog trailer (WH29)', () => {
  it('warns about a pending revision that decides nothing, and never about the empty working copy', () => {
    const issues = WorkstreamCheck.run({
      files: [stream],
      revisions: [
        { commit: 'c1', description: 'feat(web): zoom\n\nChangelog: Zoom any image.' },
        { commit: 'c2', description: 'test: more\n\nChangelog: none' },
        { commit: 'c3', description: 'fix(cli): completions never boot' },
        { commit: 'c4', description: '' },
      ],
    })
    assert.deepStrictEqual(
      issues.map(issue => [issue.rule, issue.severity, issue.path]),
      [['missing-changelog', 'warning', 'revision c3']],
    )
  })
})
