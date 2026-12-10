import { afterEach, assert, describe, it } from '@effect/vitest'
import type { ApprovalView } from '@maocode/runtime-contracts/ui'
import { pageApprovalViews } from '../src/approval-views.ts'

/**
 * The page's approval views: a view that says its wait is a question makes every surface ask for an answer ("Needs your
 * answer"); a view without `question`, or a tool nobody declares, keeps "Needs approval".
 */

const approval: ApprovalView = {
  _tag: 'ApprovalView',
  plugin: 'codex',
  id: 'codex.approval.question',
  tool: 'question',
  decide: false,
  actions: [{ label: 'Skip', command: 'runs.approve', input: { runId: '$runId' } }],
}
const asked: ApprovalView = { ...approval, question: true }

const provide = (views: ReadonlyArray<ApprovalView>) => pageApprovalViews.provide({ views: () => views, subscribe: () => () => undefined })

describe('pageApprovalViews', () => {
  afterEach(() => provide([]))

  it('asks for an answer only on a tool whose view says it is a question', () => {
    provide([asked])
    assert.isTrue(pageApprovalViews.asksQuestion('question'))
    assert.isFalse(pageApprovalViews.asksQuestion('fs.write'))
    assert.isFalse(pageApprovalViews.asksQuestion(undefined))
    provide([approval])
    assert.isFalse(pageApprovalViews.asksQuestion('question'), 'a view without question keeps "Needs approval"')
    assert.deepStrictEqual(
      pageApprovalViews.views().map(each => each.tool),
      ['question'],
    )
  })
})
