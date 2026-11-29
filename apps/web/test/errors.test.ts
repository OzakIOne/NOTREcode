import { assert, describe, it } from '@effect/vitest'
import { InvalidInput, OperationDenied, OperationFailed, resolutionError } from '@maocode/kernel'
import { describeError, errorDescription } from '../src/web/errors.ts'

/**
 * What a person reading the page gets: one sentence and one next step. Never the error tag, an operation id, a Schema
 * path or a stack — those live on `detail`, which a caller logs instead of showing.
 */
const internalNames = [/[A-Z][A-Za-z]+(?:Error|NotFound|Denied|Required|Drift)\b/u, /\b[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+\b/u, /\bat\s+\[/u, /node_modules/u]

const assertPlain = (text: string) => {
  for (const pattern of internalNames) assert.notMatch(text, pattern, `internal name in: ${text}`)
}

const wire = (fields: Readonly<Record<string, string>>) => fields

describe('describeError', () => {
  it('renders a refused permission as one sentence and the command that changes it', () => {
    const text = describeError(new OperationDenied({ operationId: 'traces.list', by: 'transport', reason: 'traces.list is not exposed to this caller' }))
    assert.strictEqual(
      text,
      'That action was refused: that step is not exposed to this caller. Ask a person to allow it, or change the approval mode with `mao approvals set-mode auto-edit`.',
    )
    assertPlain(text)
  })

  it('renders a domain error with the hint the operation wrote', () => {
    const text = describeError(wire({ _tag: 'ThreadNotFound', thread: 'nope', hint: 'Open it from `mao threads list --all`.' }))
    assert.strictEqual(text, 'There is no such thread. Open it from `mao threads list --all`.')
    assertPlain(text)
  })

  it('renders a Schema decode failure as one sentence and the command that explains the input', () => {
    const text = describeError(new InvalidInput({ operationId: 'config.set', by: 'boundary', message: 'Expected number\n  at ["server"]["port"]' }))
    assert.strictEqual(text, 'That value does not match what this command accepts. Run `mao config set --help` for the flags and values it takes.')
    assertPlain(text)
  })

  it('renders a missing binary as one sentence and the install step', () => {
    const text = describeError(
      new OperationFailed({
        operationId: 'workspaces.list',
        error: { _tag: 'JjCommandFailed', command: 'jj log', exitCode: -1, stderr: 'spawn jj ENOENT' },
      }),
    )
    assert.strictEqual(
      text,
      'The `jj` program this step needs is not installed or not on PATH. Install `jj` (`jj --version` checks it), then run the command again.',
    )
    assertPlain(text)
  })

  it('renders a disabled plugin command as one sentence and the command that lists plugins', () => {
    const text = describeError(
      resolutionError({ operationId: 'hello.greet', kind: 'UnknownOperation', involved: [], message: 'hello.greet is not registered' }),
    )
    assert.strictEqual(
      text,
      'That command is not available in this installation. Run `mao plugins list` to see which plugins are on, then `mao plugins enable <name>`.',
    )
    assertPlain(text)
  })

  it('gives a first turn with no model a remedy this page can act on', () => {
    const text = describeError(wire({ _tag: 'AgentModelMissing', message: 'failed', hint: 'Run `mao setup` to connect a model.' }))
    assert.strictEqual(
      text,
      'Something failed while running that step. no model is connected yet — connect one in Settings › Accounts, or run `mao setup` on the host',
    )
  })

  it('keeps the cause on detail, and falls back to one sentence for a value that is not a wire error', () => {
    const view = errorDescription(new OperationDenied({ operationId: 'fs.write', reason: 'path is a secret', by: 'fixture-deny/no-secrets' }))
    assert.strictEqual(view.message, 'That action was refused: path is a secret.')
    assert.include(view.detail, 'fixture-deny/no-secrets')
    assert.strictEqual(
      describeError(new Error('boom')),
      'Something failed while running that step. Retry it; if it fails again, `mao doctor` checks the installation.',
    )
  })
})
