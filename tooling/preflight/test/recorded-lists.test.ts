import { assert, describe, it } from '@effect/vitest'
import { recordedLists } from '@notrecode/project-checks/tree-guards'
import { RecordedLists } from '../recorded-lists.ts'

const loopList = 'plugins/agent-loop/test/contributions-snapshot.test.ts'
const diff = (file: string, ...moved: ReadonlyArray<string>) =>
  [`diff --git a/${file} b/${file}`, 'index 1..2 100644', `--- a/${file}`, `+++ b/${file}`, '@@ -1,0 +2 @@ const queue = {', ...moved].join('\n')
const candidates = (file: string, ...moved: ReadonlyArray<string>) => RecordedLists.candidates({ changed: [file], diff: diff(file, ...moved) })

describe('the recorded lists of the small check', () => {
  it('names the agent loop list for the two lines that stopped a batch on 2026-12-25', () => {
    // Queue 3860 added an operation, 3866 a contribution around another one.
    for (const [file, line] of [
      ['plugins/agent-loop/src/questions.ts', "+    contribute(questionsReviewed).impl({ name: 'sqlite', strength: 'default', run: reviewed }),"],
      ['plugins/agent-loop/src/queue.ts', '+      contribute(agentSteer).around({'],
    ] as const)
      assert.include(candidates(file, line), loopList)
  })

  it('names the lists a new operation joins: those for a person, and the reads that start no program', () => {
    const named = candidates('plugins/x/src/contracts.ts', '+export const xRead = defineOperation({')
    for (const list of ['apps/cli/test/person-only.test.ts', 'packages/runtime/test/reads-without-programs.test.ts']) assert.include(named, list)
  })

  it('counts a renamed or removed registration, a flag, a setting and a generated file', () => {
    for (const line of [
      "-        name: 'agent-queue-left-behind',",
      '-  contribute(runsGet).impl({',
      '+  limit: Schema.optionalKey(Schema.Int),',
      "+    }).annotate({ description: 'How many' }),",
    ])
      assert.include(candidates('plugins/x/src/a.ts', line), loopList, line)
    for (const file of ['packages/sdk/src/generated/operations.ts', 'apps/cli/src/exposed/builtin-operations.gen.ts', 'plugins/x/features.json'])
      assert.include(RecordedLists.candidates({ changed: [file], diff: '' }), loopList, file)
  })

  it('costs a line without a declaration nothing', () => {
    assert.deepStrictEqual(
      candidates('plugins/x/src/a.ts', '-  const next = rows.length', '+  const next = rows.length + 1', '+  // contribute(runsGet) is elsewhere'),
      [],
    )
    assert.deepStrictEqual(candidates('plugins/x/test/a.test.ts', '+  contribute(runsGet).impl({'), [])
    assert.deepStrictEqual(candidates('plans/README.md', "+ name: 'x'"), [])
    // The place a hunk names is not a line of the change.
    const at = diff('plugins/x/src/a.ts', '+  return 1').replace('const queue = {', 'export const a = defineOperation({')
    assert.deepStrictEqual(RecordedLists.candidates({ changed: ['plugins/x/src/a.ts'], diff: at }), [])
  })

  it('runs the candidates the selection reaches, all of them when it cannot say, and none twice', () => {
    const [first = '', second = ''] = recordedLists
    const said = `test map: fresh\n${RecordedLists.reachedLine([first, 'plugins/x/test/a.test.ts', loopList])}\n`
    assert.deepStrictEqual(RecordedLists.reachedOf(said), [first, loopList])
    assert.deepStrictEqual(RecordedLists.reachedOf(RecordedLists.reachedLine([])), [])
    assert.isUndefined(RecordedLists.reachedOf('related tests: unknown'))
    assert.deepStrictEqual(RecordedLists.toRun({ candidates: [first, second], reached: [first], ran: [] }), [first])
    assert.deepStrictEqual(RecordedLists.toRun({ candidates: [first, second], reached: undefined, ran: [first] }), [second])
  })
})
