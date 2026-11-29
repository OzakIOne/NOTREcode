import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { PlainError } from '../src/plain-error.ts'
import { InvalidInput, OperationDenied, OperationFailed, PlanDrift, resolutionError } from '../src/errors.ts'

/**
 * The five failures a person meets first: a domain error that names itself, input a Schema could not decode, a
 * missing binary, a refused permission and a command whose plugin is off. Each must read as one sentence plus one
 * next step, and none may carry the internal names a maintainer uses (error tag, operation id, Schema path, stack
 * frame, plugin id).
 */
const internalNames = [
  /[A-Z][A-Za-z]+Error\b/u,
  /[a-z]+[A-Z][A-Za-z]+\b/u,
  /\b[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+\b/u,
  /\bat\s+\[/u,
  /\bat\s+file:/u,
  /\bnode_modules\b/u,
]

const assertPlain = (text: string) => {
  for (const pattern of internalNames) assert.notMatch(text, pattern, `internal name in: ${text}`)
}

const view = (error: unknown, commandFor?: (operationId: string) => string) => PlainError.view(error, commandFor === undefined ? {} : { commandFor })

describe('one plain-words error view', () => {
  it('renders a domain error as one sentence and one next step, with no tag', () => {
    const rendered = view(new OperationFailed({ operationId: 'threads.get', error: { _tag: 'ThreadNotFound', thread: 'nope' } }), operationId =>
      operationId === 'threads.get' ? 'mao threads show' : `mao ${operationId}`,
    )
    assert.strictEqual(rendered.code, 'not_found')
    assert.strictEqual(rendered.message, 'There is no such thread.')
    assert.strictEqual(rendered.next, 'Run `mao threads show --help` to see how to name it.')
    assertPlain(`${rendered.message} ${rendered.next}`)
    assert.include(rendered.detail, 'ThreadNotFound')
  })

  it('renders a Schema decode failure as one sentence and the command that explains it', () => {
    const rendered = view(new InvalidInput({ operationId: 'config.set', by: 'boundary', message: 'server.port: Expected number\n  at ["server"]["port"]' }))
    assert.strictEqual(rendered.code, 'invalid_input')
    assert.strictEqual(rendered.message, 'That value does not match what this command accepts.')
    assert.strictEqual(rendered.next, 'Run `mao config set --help` for the flags and values it takes.')
    assertPlain(`${rendered.message} ${rendered.next}`)
    assert.include(rendered.detail, 'Expected number')
  })

  it('renders a missing binary as one sentence and the install step', () => {
    const rendered = view(
      new OperationFailed({
        operationId: 'workspaces.list',
        error: {
          _tag: 'JjCommandFailed',
          command: 'jj log',
          exitCode: -1,
          stderr: 'spawn jj ENOENT',
          hint: 'Check that `jj` is installed (`jj --version`) and that the working directory exists.',
        },
      }),
    )
    assert.strictEqual(rendered.code, 'failed')
    assert.strictEqual(rendered.message, 'The `jj` program this step needs is not installed or not on PATH.')
    assert.strictEqual(rendered.next, 'Install `jj` (`jj --version` checks it), then run the command again.')
    assertPlain(`${rendered.message} ${rendered.next}`)
  })

  it('renders a refused permission as one sentence and the command that changes it', () => {
    const rendered = view(new OperationDenied({ operationId: 'fs.write', by: 'fixture-deny/no-secrets', reason: 'path is a secret' }))
    assert.strictEqual(rendered.code, 'refused')
    assert.strictEqual(rendered.message, 'That action was refused: path is a secret.')
    assert.strictEqual(rendered.next, 'Ask a person to allow it, or change the approval mode with `mao approvals set-mode auto-edit`.')
    assertPlain(`${rendered.message} ${rendered.next}`)
  })

  it('renders a disabled plugin command as one sentence and the command that lists plugins', () => {
    const unknown = view(resolutionError({ operationId: 'hello.greet', kind: 'UnknownOperation', involved: [], message: 'hello.greet is not registered' }))
    assert.strictEqual(unknown.code, 'not_found')
    assert.strictEqual(unknown.message, 'That command is not available in this installation.')
    assert.strictEqual(unknown.next, 'Run `mao plugins list` to see which plugins are on, then `mao plugins enable <name>`.')
    assertPlain(`${unknown.message} ${unknown.next}`)
  })

  it('keeps the cause out of the plain text and in the detail', () => {
    const rendered = view(new PlanDrift({ expected: 'pinned-a', actual: 'pinned-b', added: [], removed: ['hello'] }))
    assert.strictEqual(rendered.code, 'not_applied')
    assert.strictEqual(rendered.message, 'The plugins changed since this run started, so it cannot continue as pinned.')
    assert.strictEqual(rendered.next, 'Retry it on the current plugins with `mao runs resume <id> --re-pin`.')
    assert.strictEqual(PlainError.text(rendered), `error: ${rendered.message}\nhint: ${rendered.next}`)
    assert.strictEqual(PlainError.text(rendered, { verbose: true }), `error: ${rendered.message}\nhint: ${rendered.next}\ncause: ${rendered.detail}`)
    assert.include(rendered.detail, 'pinned-a')
  })

  it('strips the tag prefix and the trailing hint an operation spliced into its message', () => {
    const rendered = view(
      new OperationFailed({
        operationId: 'agent.run',
        error: { _tag: 'ModelError', message: 'scripted/default produced output that does not match the request — Retry the turn: model output varies.' },
      }),
    )
    assert.strictEqual(rendered.message, 'scripted/default produced output that does not match the request.')
    assertPlain(rendered.message)
  })

  it('reports input for an error no Schema knows rather than printing a tag', () => {
    const rendered = view(new Error('boom'))
    assert.strictEqual(rendered.code, 'failed')
    assert.strictEqual(rendered.message, 'Something failed while running that step.')
    assert.strictEqual(rendered.next, 'Retry it; if it fails again, `mao doctor` checks the installation.')
    assert.isTrue(Schema.is(Schema.String)(rendered.detail))
  })
})
