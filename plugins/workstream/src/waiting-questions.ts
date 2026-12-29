import type { Question } from '@notrecode/agent-loop/questions'
import type { WaitingQuestion } from './contracts.ts'

/** A stage past which a waited item no longer holds the one waiting on it: its work is built, landed or closed. */
const settledStages: ReadonlySet<string> = new Set(['built', 'landed', 'closed'])

/**
 * The reverse of a question's link (`plugins/agent-loop/README.md`): an item names the
 * questions it waits on without storing anything, because the Questions record stays the single source of truth. A
 * question names the work it is about by explicit id, so this reads its links and finds the items by the id only.
 */
export class ItemWaits {
  static settled = (stage: string | undefined) => settledStages.has(stage ?? '')

  /** The item or ask id a link names: a `check` or `ask` link holds it whole, a `plan` link holds it after the `#` (`plans/work/x.md#WH30`). */
  static linkedWorkId = (link: Pick<Question['links'][number], 'kind' | 'value'>): string | null =>
    link.kind === 'check' || link.kind === 'ask' ? link.value : link.kind === 'plan' ? (link.value.split('#')[1] ?? null) : null

  /**
   * The open questions an item waits on, from `questions.list`'s open set read through the kernel. An answered, skipped,
   * withdrawn, expired or unlinked question is not in that set, so the item stops waiting on it with nothing written on the
   * ledger; with the Questions plugin off the set is empty and an item waits on nothing.
   */
  static waitingQuestionsOf = (input: {
    readonly id: string
    readonly questions: ReadonlyArray<Pick<Question, 'id' | 'question' | 'links'>>
  }): ReadonlyArray<WaitingQuestion> =>
    input.questions
      .filter(question => question.links.some(link => ItemWaits.linkedWorkId(link) === input.id))
      .map(question => ({ id: question.id, question: question.question }))

  /** The items a line waits on, by `waits:<id>[,<id>…]` in its text: an id another line carries as `^<id>`. */
  static waitedItemsOf = (text: string): ReadonlyArray<string> =>
    [...text.matchAll(/(?:^|\s)waits:([0-9a-z]{8}(?:,[0-9a-z]{8})*)(?=\s|$)/gu)].flatMap(match => (match[1] ?? '').split(','))

  /**
   * What freed an item that waited on something and now waits on nothing: the answered questions linked to it and the items
   * it named with `waits:` that are settled. Null while one of them still holds it, and for an item that never waited.
   */
  static freedOf = (input: {
    readonly id: string
    readonly text: string
    readonly questions: ReadonlyArray<Pick<Question, 'id' | 'question' | 'links' | 'status' | 'answer'>>
    readonly stageOf: (id: string) => string | undefined
  }): {
    readonly questions: ReadonlyArray<{ readonly id: string; readonly question: string; readonly answer: string }>
    readonly items: ReadonlyArray<string>
  } | null => {
    const linked = input.questions.filter(question => question.links.some(link => ItemWaits.linkedWorkId(link) === input.id))
    const waited = ItemWaits.waitedItemsOf(input.text)
    if (linked.length === 0 && waited.length === 0) return null
    if (linked.some(question => question.status === 'open')) return null
    if (waited.some(id => !ItemWaits.settled(input.stageOf(id)))) return null
    const answered = linked.flatMap(question =>
      question.status === 'answered' && question.answer !== null
        ? [
            {
              id: question.id,
              question: question.question,
              answer: [...question.answer.selected, ...(question.answer.custom === null ? [] : [question.answer.custom])].join(', '),
            },
          ]
        : [],
    )
    return { questions: answered, items: waited }
  }
}
