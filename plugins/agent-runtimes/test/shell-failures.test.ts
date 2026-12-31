import { assert, describe, it } from '@effect/vitest'
import type { Schema } from 'effect'
import { ShellFailures } from '../src/shell-failures.ts'

const keyOf = (output: Schema.Json, options: { readonly tool?: string; readonly isError?: boolean } = {}) => {
  const failures = new ShellFailures()
  failures.noteCall('call-1', options.tool ?? 'Bash')
  return failures.failureOf('call-1', output, options.isError ?? true)?.key
}

describe('the kind of failure a shell call ends in', () => {
  // 2026-12-23: 2,535 of 2,757 such results of one week were reported as successes, because a later command ran.
  it('counts a glob zsh refused, also when the CLI reports success', () => {
    assert.strictEqual(keyOf('(eval):2: no matches found: --include=*.ts\nsrc/a.ts', { isError: false }), 'failure:shell:no-matches-found')
    assert.strictEqual(keyOf('zsh: no matches found: *.md'), 'failure:shell:no-matches-found')
  })

  it('names the other classes only on a failed call', () => {
    const cases = [
      ['(eval):1: command not found: rg2', 'command-not-found'],
      ['bash: line 1: rg2: command not found', 'command-not-found'],
      ['Error: in prepare, no such column: createdAt', 'no-such-column'],
      ['grep: invalid option -- P', 'unknown-option'],
      ["(eval):3: parse error near `)'", 'parse-error'],
      ['cat: notes.md: No such file or directory', 'no-such-file'],
    ] as const
    for (const [output, id] of cases) {
      assert.strictEqual(keyOf(output), `failure:shell:${id}`)
      assert.isUndefined(keyOf(output, { isError: false }), `${id} in the output of a command that succeeded is not a failure`)
    }
  })

  it('keeps missing workspace and relative file paths out of the failure record', () => {
    const failures = new ShellFailures()
    failures.noteCall('workspace', 'shell')
    failures.noteCall('relative', 'Bash')
    const workspace = failures.failureOf('workspace', 'zsh:cd:1: no such file or directory: /scratch/private-workspace', true)
    const relative = failures.failureOf('relative', 'cat: private-file.ts: No such file or directory', true)
    assert.strictEqual(workspace?.key, 'failure:shell:no-such-file')
    assert.deepStrictEqual(relative, workspace)
    assert.notInclude(JSON.stringify(workspace), 'private-')
  })

  it('reads every shape a CLI answers in', () => {
    const line = '(eval):1: no matches found: *.md'
    assert.strictEqual(keyOf([{ type: 'text', text: line }]), 'failure:shell:no-matches-found')
    assert.strictEqual(keyOf({ text: line }), 'failure:shell:no-matches-found')
    assert.strictEqual(keyOf({ output: line, exitCode: 1, status: 'failed' }, { tool: 'shell' }), 'failure:shell:no-matches-found')
  })

  it('leaves out other tools, a quoted message and a failure with no class', () => {
    assert.isUndefined(keyOf('(eval):1: no matches found: *.md', { tool: 'Read' }))
    assert.isUndefined(keyOf('the log says "zsh: no matches found: *.md"'))
    assert.isUndefined(keyOf('3 tests failed'))
  })

  it('records the same glob failure for an eval diagnostic and a named zsh diagnostic', () => {
    const failures = new ShellFailures()
    failures.noteCall('call-1', 'Bash')
    failures.noteCall('call-2', 'shell')
    const found = failures.failureOf('call-1', 'zsh: no matches found: private-name-*', true)
    assert.strictEqual(found?.key, 'failure:shell:no-matches-found')
    assert.deepStrictEqual(failures.failureOf('call-2', '(eval):2: no matches found: *.ts', false), found)
    assert.notInclude(JSON.stringify(found), 'private-name')
  })
})
