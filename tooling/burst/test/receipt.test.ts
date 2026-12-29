import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'
import { Precheck, PrecheckReceipt } from '../receipt.ts'

/**
 * The precheck receipt is the executor's one cheap proof before its single commit: format and lint on the files it
 * changed, plus the tests the selection says that change must run. It stays focused on purpose — typecheck and knip are
 * pooled on the integrator's fleet host, where one run covers the whole burst. The receipt is data, so the integrator
 * reads what each child actually ran instead of trusting its prose.
 */

const sha = '9cd3612c4354'
const check = (id: 'fmt' | 'lint' | 'tests', status: 'passed' | 'failed' | 'timed-out' | 'skipped', exitCode = 0) => ({
  id,
  command: `${id} command`,
  status,
  exitCode,
  seconds: 1,
  outputTail: '',
})

describe('precheck receipt', () => {
  it('plans fmt, lint:changed and the selected own tests as the three checks, in that order', () => {
    const plan = Precheck.planOf({ root: '/repo', sha, base: '@-', slice: 'docs-sweep', files: ['docs/a.md', 'tooling/x.ts'] }).plan
    expect(plan.checks.map(entry => entry.id)).toEqual(['fmt', 'lint', 'tests'])
    expect(plan.checks[0]?.command).toEqual(['/repo/node_modules/.bin/oxfmt', '--check', '--no-error-on-unmatched-pattern', 'docs/a.md', 'tooling/x.ts'])
    expect(plan.checks[1]?.command).toEqual(['node', '--run', 'lint:changed'])
    expect(plan.checks[2]?.command).toEqual(['node', '--run', 'test:select', '--', '--base', '@-', '--run'])
  })

  it('refuses a precheck on a change no file moved, and a sha that is not a commit id', () => {
    expect(Precheck.planOf({ root: '/repo', sha, base: '@-', slice: null, files: [] }).refusal?.message).toContain('a receipt over no file proves nothing')
    expect(Precheck.planOf({ root: '/repo', sha: 'wip', base: '@-', slice: null, files: ['a.ts'] }).refusal?.message).toContain('not a commit id')
  })

  it('is ok only when every check passed, and a skipped check says why', () => {
    const passed = Precheck.receiptOf({
      plan: Precheck.planOf({ root: '/repo', sha, base: '@-', slice: null, files: ['a.ts'] }).plan,
      results: [check('fmt', 'passed'), check('lint', 'passed'), check('tests', 'passed')],
    })
    expect(passed.ok).toBe(true)
    const failed = Precheck.receiptOf({
      plan: Precheck.planOf({ root: '/repo', sha, base: '@-', slice: null, files: ['a.ts'] }).plan,
      results: [check('fmt', 'passed'), check('lint', 'failed', 1), check('tests', 'passed')],
    })
    expect(failed.ok).toBe(false)
    const skipped = Precheck.receiptOf({
      plan: Precheck.planOf({ root: '/repo', sha, base: '@-', slice: null, files: ['a.ts'] }).plan,
      results: [check('fmt', 'skipped'), check('lint', 'passed'), check('tests', 'passed')],
    })
    expect(skipped.ok).toBe(true)
    expect(skipped.checks[0]?.status).toBe('skipped')
  })

  it('refuses a red receipt, and one that calls itself ok over a failed check', () => {
    const receipt = Precheck.receiptOf({
      plan: Precheck.planOf({ root: '/repo', sha, base: '@-', slice: null, files: ['a.ts'] }).plan,
      results: [check('fmt', 'passed'), check('lint', 'failed', 1), check('tests', 'passed')],
    })
    expect(Precheck.refusalOf({ receipt })?.message).toContain('did not pass')
    expect(Precheck.refusalOf({ receipt: { ...receipt, ok: true } })?.message).toContain('ok: true')
  })

  it('refuses a receipt whose sha no longer names the working copy (the tree moved during the precheck)', () => {
    const receipt = Precheck.receiptOf({
      plan: Precheck.planOf({ root: '/repo', sha, base: '@-', slice: null, files: ['a.ts'] }).plan,
      results: [check('fmt', 'passed'), check('lint', 'passed'), check('tests', 'passed')],
    })
    expect(Precheck.refusalOf({ receipt, finalSha: sha })).toBeNull()
    expect(Precheck.refusalOf({ receipt, finalSha: 'd43ab76c0000' })?.message).toContain('moved during the precheck')
  })

  it.effect('writes one JSON receipt under .notrecode/burst/receipts and reads it back through its Schema', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'burst-receipt-' })
      const receipt = Precheck.receiptOf({
        plan: Precheck.planOf({ root, sha, base: '@-', slice: 'docs-sweep', files: ['docs/a.md'] }).plan,
        results: [check('fmt', 'passed'), check('lint', 'passed'), check('tests', 'passed')],
      })
      const written = yield* Precheck.write({ root, receipt })
      expect(written).toBe(path.join(root, '.notrecode/burst/receipts', `${sha}.json`))
      const decoded = Schema.decodeUnknownSync(PrecheckReceipt)(JSON.parse(yield* fs.readFileString(written)))
      expect(decoded.sha).toBe(sha)
      expect(decoded.slice).toBe('docs-sweep')
      expect(decoded.files).toEqual(['docs/a.md'])
      expect(decoded.checks.map(entry => entry.id)).toEqual(['fmt', 'lint', 'tests'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
