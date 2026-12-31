import { assert, describe, it } from '@effect/vitest'
import type { StepOutcome } from '../../lint-all/main.ts'
import { QuickPreflight } from '../quick.ts'

const outcome = (name: string, code = 0, stdout = ''): StepOutcome => ({ name, code, millis: 10, stdout, stderr: '' })
const passed = ' Test Files  40 passed (40)\n      Tests  310 passed (310)\n'
const names = (changed: ReadonlyArray<string>) => QuickPreflight.steps({ changed, deleted: [] }).map(step => step.name)

describe('the quick preflight', () => {
  it('runs the rule tests whatever changed, and the type checker only where source changed', () => {
    assert.include(names(['plans/README.md']), 'rules')
    assert.notInclude(names(['plans/README.md']), 'typecheck')
    const source = names(['plugins/threads/src/index.ts'])
    for (const step of ['typecheck', 'rules', 'fmt', 'agents', 'tree-rules']) assert.include(source, step)
  })

  it('runs the generators only to judge a red features step', () => {
    const source = names(['plugins/threads/src/index.ts'])
    for (const step of ['regen', 'map']) assert.notInclude(source, step)
    assert.deepStrictEqual(QuickPreflight.generatorsFor([outcome('features'), outcome('typecheck', 1)]), [])
    const needed = QuickPreflight.generatorsFor([outcome('features', 1)]).map(step => step.name)
    assert.sameMembers([...needed], ['regen', 'map'])
    const renamed = 'broken a/b: a title is not in plugins/a/test/b.test.ts'
    const operation = 'broken a/b: operation a.open is in no feature-map row'
    const judged = (finding: string) =>
      QuickPreflight.verdictOf({
        outcomes: [
          outcome('rules', 0, passed),
          outcome('features', 1, `✗ ${finding}\n`),
          outcome('map', 1, '✗ unmapped: `a.open` is registered but the feature map does not list it\n'),
        ],
        millis: 5,
      })
    assert.deepStrictEqual(judged(renamed).reds, [`features: ${renamed}`])
    assert.isTrue(judged(operation).green)
  })

  it('takes another command for the rule tests', () => {
    const steps = QuickPreflight.steps({ changed: ['plans/README.md'], deleted: [], rules: ['node', 'rules.ts'] })
    assert.deepStrictEqual(steps.find(step => step.name === 'rules')?.command, ['node', 'rules.ts'])
  })

  it('runs the unit files it is given beside the rule tests, none twice, and names their reds, one out of time too', () => {
    const steps = (nearby: ReadonlyArray<string>) => QuickPreflight.steps({ changed: ['plugins/x/src/a.ts'], deleted: [], nearby })
    const small = steps(['plugins/x/test/a.test.ts'])
    assert.include(small.find(step => step.name === 'tests')?.command ?? [], 'plugins/x/test/a.test.ts')
    for (const step of ['typecheck', 'fmt'])
      assert.include(
        small.map(each => each.name),
        step,
      )
    // A landing batch was refused after nine minutes for one stale path in a Markdown file, which only these tests read (2026-12-25).
    for (const list of [small, steps([]), QuickPreflight.steps({ changed: ['plans/README.md'], deleted: [], nearby: [] })])
      assert.include(list.find(step => step.name === 'rules')?.command ?? [], 'tooling/agents-md/test/')
    const guard = 'tooling/agents-md/test/agents-md.test.ts'
    assert.notInclude(steps([guard, 'plugins/x/test/a.test.ts']).find(step => step.name === 'tests')?.command ?? [], guard)
    assert.isUndefined(steps([guard]).find(step => step.name === 'tests'))
    assert.notInclude(
      steps([]).map(step => step.name),
      'tests',
    )
    const late = ' FAIL  |unit| plugins/x/test/a.test.ts > one\nError: Test timed out in 10000ms.\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n'
    const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('typecheck'), outcome('tests', 1, late)], millis: 5 })
    assert.isFalse(verdict.green)
    assert.deepStrictEqual(verdict.reds, ['tests: plugins/x/test/a.test.ts > one (out of time)'])
    assert.isTrue(QuickPreflight.verdictOf({ outcomes: [outcome('typecheck'), outcome('tests', 0, passed)], millis: 5 }).green)
    assert.isTrue(QuickPreflight.verdictOf({ outcomes: [outcome('typecheck')], millis: 5 }).green)
    assert.deepStrictEqual(QuickPreflight.verdictOf({ outcomes: [outcome('tests')], millis: 5 }).reds, ['tests: no test ran'])
  })

  it('names every red at once, and each failing rule test', () => {
    const rules =
      ' FAIL  |unit| tooling/a.test.ts > one\n FAIL  |unit| tooling/b.test.ts > two\n Test Files  2 failed | 38 passed (40)\n      Tests  2 failed | 308 passed (310)\n'
    const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('typecheck', 2), outcome('rules', 1, rules), outcome('oxlint', 1)], millis: 5 })
    assert.isFalse(verdict.green)
    assert.deepStrictEqual(verdict.reds, ['typecheck', 'rules: tooling/a.test.ts > one', 'rules: tooling/b.test.ts > two', 'oxlint'])
    assert.deepStrictEqual(verdict.rules, { files: 38, tests: 308 })
  })

  it('calls a run with a rule test out of time neither red nor green, and still names the one that failed', () => {
    const late = ' FAIL  |unit| tooling/a.test.ts > one\n FAIL  |unit| tooling/b.test.ts > two\nError: Test timed out in 10000ms.\n'
    const counts = ' Test Files  1 failed | 39 passed (40)\n      Tests  2 failed | 308 passed (310)\n'
    const slow = QuickPreflight.verdictOf({ outcomes: [outcome('rules', 1, `${late}${counts}`)], millis: 5 })
    assert.isFalse(slow.green)
    assert.deepStrictEqual(slow.reds, [])
    assert.strictEqual(QuickPreflight.exitCode(slow), 2)
    assert.include(QuickPreflight.late(slow), 'tooling/b.test.ts > two')
    assert.deepStrictEqual(slow.unchecked, ['tooling/a.test.ts > one (out of time)', 'tooling/b.test.ts > two (out of time)'])
    const broken = QuickPreflight.verdictOf({
      outcomes: [outcome('rules', 1, `${late}\n FAIL  |unit| tooling/c.test.ts > three\nAssertionError: expected 1 to equal 2\n${counts}`)],
      millis: 5,
    })
    assert.deepStrictEqual(broken.reds, ['rules: tooling/c.test.ts > three'])
    assert.strictEqual(QuickPreflight.exitCode(broken), 1)
    assert.strictEqual(QuickPreflight.exitCode(QuickPreflight.verdictOf({ outcomes: [outcome('rules', 0, passed)], millis: 5 })), 0)
  })

  it('names each tree rule and file that is red, and spells the report out', () => {
    const reds = [
      { rule: 'vocabulary', file: 'plugins/a/ui/view.ts', message: 'line 3 says "chat"' },
      { rule: 'vocabulary', file: 'plugins/a/ui/view.ts', message: 'line 9 says "chat"' },
      { rule: 'G12', file: 'tooling/b.ts', message: 'imports another root' },
    ]
    const tree = outcome('tree-rules', 1, `${JSON.stringify({ green: false, rulesRun: 24, reds })}\n`)
    const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('rules', 0, passed), tree], millis: 5 })
    assert.deepStrictEqual(verdict.reds, ['tree-rules: vocabulary plugins/a/ui/view.ts', 'tree-rules: G12 tooling/b.ts'])
    assert.strictEqual(QuickPreflight.stepOf(verdict.reds[0] ?? ''), 'tree-rules')
    assert.include(QuickPreflight.outputOf(tree), 'G12 tooling/b.ts: imports another root')
    const crashed = QuickPreflight.verdictOf({ outcomes: [outcome('rules', 0, passed), outcome('tree-rules', 1, 'boom')], millis: 5 })
    assert.deepStrictEqual(crashed.reds, ['tree-rules'])
  })

  it('never calls tree rules that judged nothing green', () => {
    const report = (rulesRun: number) => JSON.stringify({ green: true, rulesRun, reds: [] })
    const of = (tree: StepOutcome) => QuickPreflight.verdictOf({ outcomes: [outcome('rules', 0, passed), tree], millis: 5 })
    for (const tree of [outcome('tree-rules', 2), outcome('tree-rules', 0, 'nothing to do'), outcome('tree-rules', 0, report(0))]) {
      const verdict = of(tree)
      assert.isFalse(verdict.green)
      assert.strictEqual(QuickPreflight.exitCode(verdict), 2)
      assert.include(QuickPreflight.late(verdict), 'tree-rules')
    }
    assert.strictEqual(QuickPreflight.exitCode(of(outcome('tree-rules', 0, report(24)))), 0)
  })

  it('is red when the rule tests exit 0 without running one', () => {
    const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('rules', 0, 'nothing to do')], millis: 5 })
    assert.deepStrictEqual(verdict.reds, ['rules: no test ran'])
  })

  it('stays green for what the lander regenerates by itself', () => {
    const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('rules', 0, passed), outcome('regen', 1), outcome('fmt', 1)], millis: 5 })
    assert.isTrue(verdict.green)
    assert.sameMembers([...verdict.repaired], ['regen', 'fmt'])
  })

  it('is red for any step that crashed, whatever that step is excused for, and says to run it on another host', () => {
    const late =
      ' FAIL  |unit| tooling/a.test.ts > one\nError: Test timed out in 10000ms.\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 9 passed (10)\n'
    for (const crashed of [
      outcome('fmt', 139),
      outcome('related', 134),
      outcome('tree-rules', 137),
      outcome('rules', 139, late),
      outcome('tests', 134, passed),
      outcome('generated', 139),
    ]) {
      const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('typecheck'), crashed], millis: 5, host: 'fleet-a' })
      assert.isFalse(verdict.green, crashed.name)
      assert.strictEqual(QuickPreflight.exitCode(verdict), 1, crashed.name)
      assert.deepStrictEqual(verdict.reds, [`${crashed.name}: crashed on fleet-a (exit ${String(crashed.code)}), not checked: run it again on another host`])
      assert.deepStrictEqual(verdict.repaired, [])
      assert.strictEqual(verdict.steps.find(step => step.name === crashed.name)?.code, crashed.code)
      assert.deepStrictEqual(QuickPreflight.crashedIn(verdict), [crashed.name])
    }
  })

  it('checks the operation tables in the small check, when the change can move them', () => {
    const small = (changed: ReadonlyArray<string>) => QuickPreflight.steps({ changed, deleted: [], nearby: [] })
    const command = small(['plugins/runs/src/count-by-kind.ts']).find(step => step.name === 'generated')?.command ?? []
    for (const part of ['--check', 'packages/sdk', 'cli-exposed']) assert.include(command, part)
    for (const changed of ['plans/README.md', 'plugins/runs/test/undo-steps.test.ts'])
      assert.notInclude(
        small([changed]).map(step => step.name),
        'generated',
      )
    assert.notInclude(names(['plugins/runs/src/count-by-kind.ts']), 'generated')
  })

  it('is red for an outdated operation table, and names the file and the command', () => {
    const judged = (stderr: string) => QuickPreflight.verdictOf({ outcomes: [{ ...outcome('generated', 1), stderr }], millis: 5 })
    const files = 'packages/sdk/src/generated/operations.ts, apps/cli/src/exposed/builtin-operations.gen.ts'
    const stale = judged(`stale: ${files}\nRun node --run regen in this tree\n`)
    assert.isFalse(stale.green)
    assert.deepStrictEqual(stale.reds, [`generated: ${files} outdated; run \`node --run regen\` and commit what it wrote`])
    assert.match(judged('could not check: packages/sdk\n').reds.join(), /could not run/u)
    assert.match(
      QuickPreflight.uncovered([outcome('tests'), outcome('generated')]).join('\n'),
      /not checked: the other generated files, map \(generated files\); the landing gate/u,
    )
  })

  it('runs the guards of what the web page downloads in the small check, when the change can move it, and names their reds', () => {
    const small = (changed: string) => QuickPreflight.steps({ changed: [changed], deleted: [], nearby: [] })
    for (const changed of ['plugins/runs/src/count-by-kind.ts', 'packages/sdk/package.json', 'apps/web/src/web/url-state.ts', 'pnpm-lock.yaml']) {
      const command = small(changed).find(step => step.name === 'web')?.command ?? []
      for (const guard of ['boot-preload', 'browser-bundle-size', 'browser-safe-server']) assert.include(command.join(' '), guard, changed)
    }
    for (const changed of ['plans/README.md', 'tooling/regen/main.ts', 'plugins/runs/test/undo-steps.test.ts'])
      assert.notInclude(
        small(changed).map(step => step.name),
        'web',
      )
    assert.notInclude(names(['plugins/runs/src/count-by-kind.ts']), 'web')
    const red =
      ' FAIL  |unit| packages/sdk/test/browser-bundle-size.test.ts > size\nAssertionError: 9 over 8\n Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 4 passed (5)\n'
    const judged = (web: StepOutcome) => QuickPreflight.verdictOf({ outcomes: [outcome('tests', 0, passed), web], millis: 5 })
    assert.deepStrictEqual(judged(outcome('web', 1, red)).reds, ['web: packages/sdk/test/browser-bundle-size.test.ts > size'])
    assert.deepStrictEqual(judged(outcome('web')).reds, ['web: no test ran'])
    assert.isTrue(judged(outcome('web', 0, passed)).green)
  })

  it('names each outdated recorded list, and keeps the line that carries them out of the advice', () => {
    assert.deepStrictEqual(QuickPreflight.listSteps([]), [])
    const [step] = QuickPreflight.listSteps(['plugins/agent-loop/test/contributions-snapshot.test.ts'])
    assert.include(step?.command ?? [], 'plugins/agent-loop/test/contributions-snapshot.test.ts')
    const red =
      ' FAIL  |unit| plugins/agent-loop/test/contributions-snapshot.test.ts > the loop\nAssertionError: 68 to equal 67\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n'
    const verdict = QuickPreflight.verdictOf({ outcomes: [outcome('tests', 0, passed), outcome('lists', 1, red)], millis: 5 })
    assert.deepStrictEqual(verdict.reds, ['lists: plugins/agent-loop/test/contributions-snapshot.test.ts > the loop'])
    const related = { ...outcome('related'), stdout: 'related tests: 3 files\nrecorded lists this change reaches: none\n' }
    assert.deepStrictEqual(QuickPreflight.relatedLines([related]), ['related tests: 3 files'])
  })

  it('says how long the related tests take a gate, and is never red for it', () => {
    const at = (changed: string) => QuickPreflight.steps({ changed: [changed], deleted: [], nearby: [], base: 'HEAD^' }).map(step => step.name)
    assert.include(at('plugins/runs/src/count-by-kind.ts'), 'related')
    assert.notInclude(at('plans/README.md'), 'related')
    const crashed = [outcome('fmt'), outcome('related', 1)]
    assert.isTrue(QuickPreflight.verdictOf({ outcomes: crashed, millis: 5 }).green)
    assert.match(QuickPreflight.relatedLines(crashed).join(), /^related tests: unknown/u)
    assert.deepStrictEqual(QuickPreflight.relatedLines([{ ...outcome('related'), stdout: 'related tests: 3 files\n' }]), ['related tests: 3 files'])
    assert.deepStrictEqual(QuickPreflight.relatedLines([outcome('fmt')]), [])
  })

  it('says what it leaves to the gate: the slow tests, and the generated files unless both generators ran', () => {
    const [generated = '', slow = ''] = QuickPreflight.uncovered([outcome('rules'), outcome('typecheck')])
    assert.match(generated, /^not checked: regen, map /u)
    assert.match(slow, /^not checked: .*render-parity/u)
    assert.deepStrictEqual(QuickPreflight.uncovered([outcome('rules'), outcome('regen'), outcome('map')]), [slow])
    assert.include(slow, 'boot-preload')
    assert.notInclude(QuickPreflight.uncovered([outcome('rules'), outcome('web')]).join('\n'), 'boot-preload')
    const rules = QuickPreflight.steps({ changed: ['plans/README.md'], deleted: [] }).find(step => step.name === 'rules')?.command ?? []
    for (const part of ['render-parity', 'render-parity-runs', 'render-parity-triggers']) assert.notInclude(rules, `apps/cli/test/${part}.test.ts`)
    assert.include(rules, 'tooling/tree-rules/test/kit-reuse.test.ts')
    assert.notInclude(rules, 'tooling/tree-rules/test/tree-rules.test.ts')
  })

  it('holds a line only for the reds main does not have', () => {
    const line = ['rules: a.test.ts > one', 'rules: b.test.ts > two', 'oxlint']
    assert.deepStrictEqual(QuickPreflight.ownReds({ line, main: ['rules: a.test.ts > one'] }), ['rules: b.test.ts > two', 'oxlint'])
    assert.strictEqual(QuickPreflight.stepOf('rules: a.test.ts > one'), 'rules')
  })
})
