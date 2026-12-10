import { ApprovalQuestions } from '@maocode/runtime-contracts/approval-buttons'
import { Option, Schema } from 'effect'
import type { WaitingQuestion } from './run-control-facts.ts'

/**
 * Reading the open question a run waits on out of a `questions.list` answer. Loaded with the first question wait, so the
 * page's initial chunk carries none of it (`apps/web/test/bundle-budget.test.ts`).
 */

/** What the card reads of an open question: decoded here, so the page carries no agent-loop Schema. */
const OpenQuestions = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    question: Schema.String,
    options: Schema.Array(Schema.Struct({ label: Schema.String, description: Schema.optionalKey(Schema.String) })),
    multiSelect: Schema.Boolean,
    allowCustom: Schema.Boolean,
  }),
)

/** The thread a `runs.get` answer names; null for a run on no thread. */
export const threadOfRun = (options: { readonly answer: unknown }): string | null =>
  Option.match(Schema.decodeUnknownOption(Schema.Struct({ threadId: Schema.NullOr(Schema.String) }))(options.answer), {
    onNone: () => null,
    onSome: run => run.threadId,
  })

/** The open question the run parked with (`reason` is its own words), newest first; null when none matches. */
export const waitingQuestionOf = (options: { readonly answer: unknown; readonly reason: string; readonly agent: string }): WaitingQuestion | null => {
  const found = Option.getOrUndefined(Schema.decodeUnknownOption(OpenQuestions)(options.answer))?.find(each => each.question === options.reason)
  return found === undefined
    ? null
    : {
        id: found.id,
        text: ApprovalQuestions.text({ text: found.question, agent: options.agent }),
        asker: options.agent,
        options: found.options.map(option => ({ label: option.label, description: option.description ?? '' })),
        multiSelect: found.multiSelect,
        allowCustom: found.allowCustom,
      }
}
