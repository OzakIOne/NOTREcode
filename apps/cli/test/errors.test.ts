import { assert, describe, it } from '@effect/vitest'
import { GenerationRejected, generationRejectedMessage, InvalidInput, resolutionError } from '@maocode/kernel'
import { cliErrors } from '../src/errors.ts'

/**
 * `mao status`, `mao threads list` and `mao runs show` all boot the plugin set, so a rejected generation reaches them
 * before any command runs. The promise of the hint ("Fix each listed resolution error, each carries its own hint") is
 * only kept if the list is printed.
 */
describe('a rejected plugin generation', () => {
  const errors = [
    resolutionError({ operationId: 'agent.run', kind: 'UnknownOperation', involved: [], message: 'contributions target unknown operation agent.run' }),
    resolutionError({ operationId: 'agents.list', kind: 'UnknownOperation', involved: [], message: 'contributions target unknown operation agents.list' }),
  ]
  const rejected = new GenerationRejected({
    message: generationRejectedMessage(errors),
    errors,
    hint: 'Fix each listed resolution error (each carries its own hint); the previous generation stays live until then.',
  })

  it('prints every resolution error and its own recovery path, not just the tag', () => {
    const failure = cliErrors.renderError(rejected)
    assert.strictEqual(failure.code, 'not_applied')
    assert.include(failure.message, 'agent.run')
    assert.include(failure.message, 'agents.list')
    assert.include(failure.message, 'UnknownOperation')
    assert.include(failure.hint, 'Enable the plugin that defines agent.run')
    assert.include(failure.hint, 'Enable the plugin that defines agents.list')
  })

  it('carries a message on the error itself, so a log line or Cause.pretty names the cause too', () => {
    assert.isAbove(rejected.message.length, 0)
    assert.include(rejected.message, 'UnknownOperation')
  })
})

/**
 * A hint is something a person types. The registry's operation id (`runs.retry`, `threads.list`) is not a command, and
 * `Pass JSON matching the … input schema` told a reader to hand-write JSON (QA 2026-11-26, A17, B11.8).
 */
describe('an input failure names the command, not the operation', () => {
  const render = (error: InvalidInput) => cliErrors.renderError(error)

  it('names the generated command for an operation the CLI generates', () => {
    const failure = render(new InvalidInput({ operationId: 'runs.retry', by: 'boundary', message: 'Expected string' }))
    assert.include(failure.hint, 'mao runs retry')
    assert.notInclude(failure.hint, 'Pass JSON matching the')
  })

  it('names the hand-written command that stands in for the operation', () => {
    const failure = render(new InvalidInput({ operationId: 'threads.get', by: 'boundary', message: 'Expected string' }))
    assert.include(failure.hint, 'mao threads show')
  })

  it('keeps a hint the operation wrote itself when it names a command', () => {
    const failure = render(
      new InvalidInput({
        operationId: 'runs.retry',
        by: 'operation',
        message: 'Expected string',
        hint: 'Retry it with `mao runs retry <id>`, after `mao runs list` prints the id.',
      }),
    )
    assert.strictEqual(failure.hint, 'Retry it with `mao runs retry <id>`, after `mao runs list` prints the id.')
  })

  it('replaces a hint with no way to act by the command that explains the input', () => {
    const failure = render(new InvalidInput({ operationId: 'runs.retry', by: 'operation', message: 'Expected string', hint: 'Fix the input, then retry.' }))
    assert.strictEqual(failure.hint, 'Run `mao runs retry --help` for the flags and values it takes.')
  })
})
