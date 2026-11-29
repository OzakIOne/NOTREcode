import { GenerationRejected, PlainError, ResolutionError, type PlainErrorCode } from '@maocode/kernel'
import { kebab } from '@maocode/mcp/kebab'
import { Schema } from 'effect'
import { commandTable } from './command-table.ts'

import { CliFailure, type ErrorCode, errorCodes, failure } from '@maocode/cli-plugin'
export { CliFailure, type ErrorCode, errorCodes } from '@maocode/cli-plugin'

/**
 * The command a person types for one operation, so a hint never names the operation id: the hand-written command that
 * stands in for it (`threads.get` → `mao threads show`), else the path the CLI generates from the id (`runs.retry` →
 * `mao runs retry`).
 */
const commandForOperation = (operationId: string): string => {
  const replaced = commandTable.find(entry => entry.replaces?.includes(operationId) === true)
  if (replaced !== undefined) return `mao ${replaced.path}`.trim()
  const handWritten = commandTable.find(entry => entry.target.kind === 'operations' && entry.target.operations.includes(operationId))
  if (handWritten !== undefined) return `mao ${handWritten.path}`.trim()
  return `mao ${operationId.split('.').map(kebab).join(' ')}`
}

/** The kernel's plain code as the CLI's exit-code family: the two tables say the same thing at different widths. */
const errorCodeOf = {
  not_found: 'not_found',
  refused: 'operation_failed',
  needs_approval: 'operation_failed',
  invalid_input: 'invalid_value',
  config_invalid: 'config_invalid',
  not_applied: 'not_applied',
  failed: 'operation_failed',
} satisfies Record<PlainErrorCode, ErrorCode>

/**
 * A rejected plugin generation is the whole `errors` list, and its promise is that each entry carries its own hint: a
 * reader who sees only `GenerationRejected` cannot fix anything, so both the message and the hint enumerate them.
 */
const renderRejected = (error: GenerationRejected): CliFailure =>
  failure(
    error.errors.length === 0 ? 'the plugin generation was rejected' : error.message,
    [...error.errors.map(each => `${each.operationId}: ${each.hint ?? each.message}`), error.hint ?? 'Fix each resolution error above, then retry.'].join('\n'),
    'not_applied',
  )

/** Narrow an unknown thrown value for main's last-resort renderer. */
const isCliFailure = Schema.is(CliFailure)

/**
 * A command this generation never registered is usually a plugin that is disabled or whose file did not load, so the hint
 * names that plugin and the two commands that bring it back: the operation's own group is the plugin id in every
 * first-party and documented plugin (`hello.greet` → `hello`).
 */
const pluginRecovery = (operationId: string): string => {
  const at = operationId.indexOf('.')
  const plugin = at > 0 ? operationId.slice(0, at) : undefined
  return plugin === undefined
    ? 'Run `mao ops` to list the operations this installation provides.'
    : `Enable the plugin that serves it with \`mao plugins enable ${plugin}\`; if it is on already, \`mao plugins history\` says what its file did and \`mao plugins update ${plugin}\` reinstalls it.`
}

/**
 * Renders any call failure through the kernel's one plain-words view: a sentence, exactly one next step naming a command
 * this CLI generates, and the cause kept in `detail` for `--verbose`, `--json` and logs. The CLI never prints a bare
 * stack for an expected failure.
 */
const renderError = (error: unknown): CliFailure => {
  if (isCliFailure(error)) return error
  if (Schema.is(GenerationRejected)(error)) return renderRejected(error)
  const view = PlainError.view(error, { commandFor: commandForOperation })
  const missing = Schema.is(ResolutionError)(error) && error.kind === 'UnknownOperation' ? pluginRecovery(error.operationId) : undefined
  return failure(view.message, missing ?? view.next, errorCodeOf[view.code], view.detail)
}

const exitCodeOf = (error: CliFailure): number => errorCodes[error.code]

/** The `--json` failure document (plan 13 decision 2): written to stderr, so stdout only ever holds a result. */
const envelope = (error: CliFailure) => {
  const fields = { code: error.code, message: error.message, hint: error.hint }
  return { schemaVersion: 1, ok: false, error: error.detail === undefined ? fields : { ...fields, detail: error.detail } }
}

/** One export for the boundary: build, detect, render and classify command failures. */
export const cliErrors = { envelope, exitCodeOf, failure, isCliFailure, renderError }
