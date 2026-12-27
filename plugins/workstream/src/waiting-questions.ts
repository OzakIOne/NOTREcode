import type { Question } from '@notrecode/agent-loop/questions'
import type { WaitingQuestion } from './contracts.ts'

/**
 * The reverse of a question's link (`plugins/agent-loop/README.md`): an item names the
 * questions it waits on without storing anything, because the Questions record stays the single source of truth. A
 * question names the work it is about by explicit id, so this reads its links and finds the items by the id only.
 */

/** The item or ask id a link names: a `check` or `ask` link holds it whole, a `plan` link holds it after the `#` (`plans/work/x.md#WH30`). */
export const linkedWorkId = (link: Pick<Question['links'][number], 'kind' | 'value'>): string | null =>
  link.kind === 'check' || link.kind === 'ask' ? link.value : link.kind === 'plan' ? (link.value.split('#')[1] ?? null) : null

/**
 * The open questions an item waits on, from `questions.list`'s open set read through the kernel. An answered, skipped,
 * withdrawn, expired or unlinked question is not in that set, so the item stops waiting on it with nothing written on the
 * ledger; with the Questions plugin off the set is empty and an item waits on nothing.
 */
export const waitingQuestionsOf = (input: {
  readonly id: string
  readonly questions: ReadonlyArray<Pick<Question, 'id' | 'question' | 'links'>>
}): ReadonlyArray<WaitingQuestion> =>
  input.questions
    .filter(question => question.links.some(link => linkedWorkId(link) === input.id))
    .map(question => ({ id: question.id, question: question.question }))
