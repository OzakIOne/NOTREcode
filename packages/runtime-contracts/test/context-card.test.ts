import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { ContextCards } from '../src/context-cards.ts'
import { contextCardsImpl, UiContribution, uiContextCards, uiContributions } from '../src/ui.ts'

/**
 * A card of the thread's context column as data (golden rule 16, owner round 39): a query, when the card has something
 * to say, when it needs the person, the rows and actions a generic renderer draws, and the one line a phone's strip
 * shows. The web column, the phone strip and `mao ui context-cards` all read the same evaluated cards.
 */

const checks = {
  _tag: 'ContextCard',
  plugin: 'project-checks',
  id: 'checks',
  title: 'Checks',
  rank: 500,
  query: { operation: 'checks.done', input: { threadId: '{threadId}' } },
  has: { field: 'run' },
  needs: { field: 'run.status', equals: 'failed', reason: ['{run.summary}'] },
  summary: ['{run.summary}'],
  rows: { list: 'run.results', label: ['{label}'], state: 'status', open: { command: 'page.panel.open', input: { kind: 'checks', run: '{checkId}' } } },
  actions: [{ id: 'rerun', title: 'Run again', command: 'page.projectchecks.run', input: {}, when: { field: 'run' } }],
} as const

const decode = Schema.decodeUnknownResult(UiContribution)

describe('ContextCard', () => {
  // r54 (Linear's issue properties, GitHub's PR sidebar): a value reads as a name, the whole path rides its tooltip and
  // its copy, and a count opens the view that lists it.
  it("fills a fact's tooltip, its copy text and the command its press runs", () => {
    const card = {
      _tag: 'ContextCard',
      plugin: 'host-open',
      id: 'where',
      title: 'Where',
      query: { operation: 'host.where' },
      summary: ['{label}'],
      facts: [
        { label: 'Folder', value: ['{label}'], tip: ['{folder}'], copy: ['{folder}'] },
        { label: 'Files', value: ['{files}'], open: { command: 'page.panel.open', input: { kind: 'review', params: { threadId: '{threadId}' } } } },
      ],
    } as const
    assert.strictEqual(decode(card)._tag, 'Success')
    const view = ContextCards.view({ card, answer: { label: 'maocode workspace', folder: '/w/maocode-threads/thread-1', files: 3 }, threadId: 't1' })
    assert.deepStrictEqual(view?.facts, [
      { label: 'Folder', value: 'maocode workspace', icon: null, tip: '/w/maocode-threads/thread-1', copy: '/w/maocode-threads/thread-1', open: null },
      {
        label: 'Files',
        value: '3',
        icon: null,
        tip: null,
        copy: null,
        open: { command: 'page.panel.open', input: { kind: 'review', params: { threadId: 't1' } } },
      },
    ])
  })

  // r116 (council round 1): a count reads in the words that agree with it, and the work a row names is a link it presses.
  it('writes a count with the form that agrees with it, and fills a row link from the row', () => {
    const card = {
      _tag: 'ContextCard',
      plugin: 'agent-loop',
      id: 'questions',
      title: 'Questions',
      query: { operation: 'questions.board', input: { threadId: '{threadId}' } },
      needs: { field: 'counts.needsYou', reason: ['{counts.needsYou|plural:question waits|questions wait}'] },
      summary: ['{counts.answered} answered'],
      rows: {
        list: 'card',
        label: ['{text}'],
        detail: ['{detail}'],
        links: {
          list: 'link',
          label: ['{kind} {value}'],
          command: 'page.panel.open',
          input: { kind: 'vcs-history', params: { threadId: '{threadId}', revision: '{value}' } },
        },
      },
    } as const
    assert.strictEqual(decode(card)._tag, 'Success')
    const board = (needsYou: number) => ({
      counts: { needsYou, answered: 1 },
      card: [
        { text: 'Keep the old API?', detail: '→ no', link: { kind: 'commit', value: '940b0ff3' } },
        { text: 'Rename the package?', detail: 'Withdrawn', link: null },
      ],
    })
    const one = ContextCards.view({ card, answer: board(1), threadId: 't1' })
    const two = ContextCards.view({ card, answer: board(2), threadId: 't1' })
    assert.strictEqual(one?.needs, '1 question waits')
    assert.strictEqual(two?.needs, '2 questions wait')
    assert.deepStrictEqual(one?.rows[0]?.links, [
      {
        label: 'commit 940b0ff3',
        command: 'page.panel.open',
        input: { kind: 'vcs-history', params: { threadId: 't1', revision: '940b0ff3' } },
      },
    ])
    assert.deepStrictEqual(one?.rows[1]?.links, [], 'a row with no link draws none')
  })

  it('is a UI contribution any client decodes', () => {
    assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(checks), checks)
  })

  it('names a query, a summary and page commands', () => {
    assert.isTrue(decode({ ...checks, summary: [] })._tag === 'Failure', 'a card has a summary line')
    assert.isTrue(decode({ ...checks, query: { operation: '' } })._tag === 'Failure', 'a card reads a query')
    assert.isTrue(
      decode({ ...checks, actions: [{ id: 'x', title: 'X', command: 'checks.run', input: {} }] })._tag === 'Failure',
      'an action runs a page.* command',
    )
    assert.isTrue(
      decode({ ...checks, settled: { field: 'run.status', equals: 'passed', as: 'answered' } })._tag === 'Success',
      'a card may declare when it is done',
    )
    assert.isTrue(decode({ ...checks, settled: { field: 'run.status', as: 'done ✓' } })._tag === 'Failure', 'how it is done is a declared word, not free text')
  })

  it('carries settled only while its test holds', () => {
    const card = { ...checks, settled: { field: 'run.status', equals: 'passed', as: 'answered' as const } }
    const run = { status: 'passed', summary: '2 passed' }
    assert.strictEqual(ContextCards.view({ card, answer: { run }, threadId: 't1' })?.settled, 'answered')
    assert.strictEqual(ContextCards.view({ card, answer: { run: { ...run, status: 'failed' } }, threadId: 't1' })?.settled, undefined)
  })

  it('shows only with content, says why it needs the person, and fills its rows and actions', () => {
    const failed = {
      run: {
        status: 'failed',
        summary: '1 of 2 failed',
        results: [
          { checkId: 'lint', label: 'Lint', status: 'passed' },
          { checkId: 'test', label: 'Test', status: 'failed' },
        ],
      },
    }
    const view = ContextCards.view({ card: checks, answer: failed, threadId: 't1' })
    assert.strictEqual(view?.id, 'project-checks.checks')
    assert.strictEqual(view?.needs, '1 of 2 failed')
    assert.strictEqual(view?.summary, '1 of 2 failed')
    assert.deepStrictEqual(
      view?.rows.map(row => [row.label, row.state, row.open?.input]),
      [
        ['Lint', 'passed', { kind: 'checks', run: 'lint' }],
        ['Test', 'failed', { kind: 'checks', run: 'test' }],
      ],
    )
    assert.deepStrictEqual(view?.facts, [])
    const branch = ContextCards.view({
      card: {
        ...checks,
        facts: [
          { label: 'Branch', value: ['{branch}'], tip: ['{remote}/{branch}'] },
          { label: 'Ahead', value: ['{ahead} to land'] },
          { label: 'Folder', value: ['{name}'], tip: ['{path}'] },
        ],
      },
      answer: { ...failed, branch: 'main', name: 'postplan own workspace', path: '/srv/postplan-threads/thread-t1' },
      threadId: 't1',
    })
    // A fact's tooltip carries what its short value leaves out (a folder's full path); none when its template is unfilled.
    assert.deepStrictEqual(
      branch?.facts,
      [
        { label: 'Branch', value: 'main', tip: null, icon: null, copy: null, open: null },
        { label: 'Folder', value: 'postplan own workspace', tip: '/srv/postplan-threads/thread-t1', icon: null, copy: null, open: null },
      ],
      'a fact whose value is missing is left out',
    )
    assert.deepStrictEqual(
      ContextCards.view({
        card: { ...checks, actions: [{ id: 'rerun', title: 'Run again', command: 'page.projectchecks.run', input: {}, primary: true }] },
        answer: failed,
        threadId: 't1',
      })?.actions.map(action => action.primary),
      [true],
      'an action may say it is the card’s main verb',
    )
    assert.deepStrictEqual(
      view?.actions.map(action => action.id),
      ['rerun'],
    )
    const passed = ContextCards.view({ card: checks, answer: { run: { ...failed.run, status: 'passed', summary: '2 passed' } }, threadId: 't1' })
    assert.strictEqual(passed?.needs, null, 'a passing run needs nobody')
    assert.strictEqual(ContextCards.view({ card: checks, answer: { run: null }, threadId: 't1' }), null, 'no run: no card')
  })

  it('draws a rule with a label before a row that opens a group, and dates a since marker', () => {
    const questions = {
      _tag: 'ContextCard',
      plugin: 'agent-loop',
      id: 'questions',
      title: 'Questions',
      query: { operation: 'questions.board', input: { threadId: '{threadId}' } },
      summary: ['{counts.answered} answered'],
      delta: { list: 'rows', at: 'updatedAt', label: ['New since {sinceDay}'] },
      rows: {
        list: 'card',
        label: ['{text}'],
        detail: ['{cardDetail}'],
        value: ['{age}'],
        divider: { field: 'latestAnswer', label: ['Latest answer'] },
        newer: 'updatedAt',
      },
    } as const
    // Fixed stamps, not the wall clock: the delta's day text is the only part that reads it, and it is asserted loosely.
    const at = 1_700_000_000_000
    const answer = {
      counts: { answered: 1 },
      rows: [
        { text: 'Ship the composer behind a flag?', cardDetail: '', age: '2m', latestAnswer: false, updatedAt: at },
        { text: 'Keep the old API?', cardDetail: '→ no', age: '1h', latestAnswer: true, updatedAt: at + 1_000 },
      ],
      card: [
        { text: 'Ship the composer behind a flag?', cardDetail: '', age: '2m', latestAnswer: false, updatedAt: at },
        { text: 'Keep the old API?', cardDetail: '→ no', age: '1h', latestAnswer: true, updatedAt: at + 1_000 },
      ],
    }
    const view = ContextCards.view({ card: questions, answer, threadId: 't1', since: at - 1 })
    assert.deepStrictEqual(
      view?.rows.map(row => [row.label, row.detail, row.value, row.divider]),
      [
        ['Ship the composer behind a flag?', null, '2m', null],
        ['Keep the old API?', '→ no', '1h', 'Latest answer'],
      ],
    )
    assert.deepStrictEqual(
      view?.rows.map(row => row.new),
      [true, true],
      'a row changed after the last look carries the dot',
    )
    assert.match(view?.delta ?? '', /^New since \S/)
    assert.strictEqual(ContextCards.view({ card: questions, answer, threadId: 't1', since: null })?.delta, null, 'a first visit has no day')
    assert.deepStrictEqual(
      ContextCards.view({ card: questions, answer, threadId: 't1', since: null })?.rows.map(row => row.new),
      [false, false],
      'and no row reads as new',
    )
  })

  it('counts what changed since the viewer last read the thread, and says nothing on a first visit', () => {
    const { needs: _needs, ...unneeded } = checks
    const plan = {
      ...unneeded,
      has: { field: 'steps' },
      delta: { list: 'steps', at: 'completedAt', label: ['{count} done since you looked'] },
    } as const
    const answer = { steps: [{ completedAt: 10 }, { completedAt: 30 }, { completedAt: 40 }, { completedAt: null }], run: null }
    assert.strictEqual(ContextCards.view({ card: plan, answer, threadId: 't1', since: 20 })?.delta, '2 done since you looked')
    assert.strictEqual(ContextCards.view({ card: plan, answer, threadId: 't1', since: 50 })?.delta, null, 'nothing newer')
    assert.strictEqual(ContextCards.view({ card: plan, answer, threadId: 't1', since: null })?.delta, null, 'a first visit')
    const run = { ...checks, delta: { at: 'run.startedAt', label: ['New run'] } } as const
    assert.strictEqual(
      ContextCards.view({ card: run, answer: { run: { status: 'passed', summary: 'ok', results: [], startedAt: 30 } }, threadId: 't1', since: 20 })?.delta,
      'New run',
    )
  })

  it('says a second count of the same baseline after the first, and alone when only it moved', () => {
    const { needs: _needs, ...unneeded } = checks
    const board = {
      ...unneeded,
      has: { field: 'rows' },
      delta: {
        list: 'card',
        at: 'cardNewAt',
        label: ['{count} new'],
        tip: ['since {sinceDay}'],
        also: { list: 'rows', at: 'othersAnsweredAt', label: ['{count} answered'] },
      },
    } as const
    const answer = { card: [{ cardNewAt: 30 }, { cardNewAt: 40 }], rows: [{ othersAnsweredAt: 35 }, { othersAnsweredAt: 10 }, { othersAnsweredAt: null }] }
    assert.strictEqual(ContextCards.view({ card: board, answer, threadId: 't1', since: 20 })?.delta, '2 new · 1 answered')
    const quiet = { card: [{ cardNewAt: 10 }], rows: [{ othersAnsweredAt: 35 }] }
    const alone = ContextCards.view({ card: board, answer: quiet, threadId: 't1', since: 20 })
    assert.strictEqual(alone?.delta, '1 answered', 'only the second count moved')
    assert.match(alone?.deltaTip ?? '', /^since \S/u, 'and the anchor still names the baseline')
    assert.strictEqual(ContextCards.view({ card: board, answer: quiet, threadId: 't1', since: 50 })?.delta, null, 'nothing newer')
  })

  it('fills the query input with the thread and the time the viewer last read it', () => {
    const delta = { ...checks, query: { operation: 'x', input: { threadId: '{threadId}', since: '{since}' } } }
    assert.deepStrictEqual(ContextCards.input({ card: delta, threadId: 't1', since: 42 }), { threadId: 't1', since: 42 })
    assert.deepStrictEqual(ContextCards.input({ card: delta, threadId: 't1', since: null }), { threadId: 't1' })
    const nested = { ...checks, query: { operation: 'x', input: { params: { threadId: '{threadId}' } } } }
    assert.deepStrictEqual(ContextCards.input({ card: nested, threadId: 't1', since: null }), { params: { threadId: 't1' } })
  })
})

/** The read every client shares (`ContextCards.read`), on a real kernel: `ui.contributions`, then each card's query. */
describe('reading the context cards', () => {
  const plan = defineOperation({
    id: 'demo.plan',
    kind: 'query',
    description: 'A plan.',
    input: Schema.Struct({ threadId: Schema.String }),
    output: Schema.Struct({ threadId: Schema.String, label: Schema.String, blocked: Schema.Boolean }),
  })
  const none = defineOperation({ id: 'demo.none', kind: 'query', description: 'Nothing.', input: Schema.Struct({}), output: Schema.Array(Schema.String) })
  const cards: ReadonlyArray<UiContribution> = [
    {
      _tag: 'ContextCard',
      plugin: 'demo',
      id: 'where',
      title: 'Where',
      rank: 100,
      query: { operation: 'demo.plan', input: { threadId: '{threadId}' } },
      summary: ['{threadId}'],
    },
    {
      _tag: 'ContextCard',
      plugin: 'demo',
      id: 'plan',
      title: 'Plan',
      rank: 400,
      query: { operation: 'demo.plan', input: { threadId: '{threadId}' } },
      needs: { field: 'blocked', reason: ['Blocked: {label}'] },
      summary: ['{label}'],
    },
    { _tag: 'ContextCard', plugin: 'demo', id: 'broken', title: 'Broken', query: { operation: 'demo.off' }, summary: ['never'] },
    { _tag: 'ContextCard', plugin: 'demo', id: 'empty', title: 'Empty', query: { operation: 'demo.none' }, summary: ['never'] },
  ]
  const demo = definePlugin({
    id: 'demo',
    version: '1.0.0',
    operations: [uiContributions, uiContextCards, plan, none],
    setup: Effect.succeed([
      contextCardsImpl,
      contribute(uiContributions).impl({ name: 'demo', strength: 'default', run: () => Effect.succeed(cards) }),
      contribute(plan).impl({
        name: 'demo',
        strength: 'default',
        run: input => Effect.succeed({ threadId: input.threadId, label: 'Step 2 of 3', blocked: true }),
      }),
    ]),
  })

  it.effect('puts the cards that need the person first, then by rank, and drops an empty answer and a query nobody serves', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([demo])
      const read = yield* kernel.invoke(uiContextCards, { threadId: 't9' })
      assert.deepStrictEqual(
        read.map(card => [card.id, card.needs, card.summary]),
        [
          ['demo.plan', 'Blocked: Step 2 of 3', 'Step 2 of 3'],
          ['demo.where', null, 't9'],
        ],
      )
    }).pipe(Effect.scoped),
  )
})
