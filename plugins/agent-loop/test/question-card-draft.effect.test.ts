import { fileInput } from '@notrecode/threads/web/answer-files'
// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { RadioGroup, RadioGroupEvents } from '@effect/ui-kit'
import { AskNumbers } from '@notrecode/web-plugin/ask-card'
import { PluginComposer } from '@notrecode/web-plugin/composer'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Question } from '../src/question-contracts.ts'
import { AnswerQuestion, QuestionCardMessage, QuestionCardNoDeps } from '../src/ui/question-card.ts'

/**
 * A half-typed answer survives a page refresh: the card keeps its draft in this browser's localStorage, per question, and
 * clears it once the answer is sent or the question is settled.
 */

/** The card's own live read, as a scene feeds it. */
const reading = Subscription.keyOf('questions', [0])

const question = (over: Partial<Question> = {}): Question => ({
  id: 'q-1',
  askedBy: 'agent:coder',
  recipient: 'person:alice',
  threadId: 't-1',
  question: 'Ship it today?',
  options: [{ label: 'Yes' }, { label: 'No' }],
  multiSelect: false,
  allowCustom: true,
  preview: null,
  status: 'open',
  answer: null,
  links: [],
  createdAt: 1_796_490_000_000,
  expiresAt: 1_796_491_800_000,
  ...over,
})

/** The shown question's own-answer field mounts the lent composer's completion: a scene acknowledges it running. */
const composing = <
  S extends { expectMount: (mount: ReturnType<typeof fileInput> | ReturnType<typeof PluginComposer.Completion> | ReturnType<typeof AskNumbers>) => S },
>(
  s: S,
  values: ReadonlyArray<Question>,
): S =>
  values.slice(0, 1).some(value => value.status === 'open' && value.allowCustom && value.heldBy === undefined)
    ? // One question alone is the form above the box: the card mounts its number keys (`AskNumbers`) too.
      s.expectMount(fileInput({})).expectMount(AskNumbers({})).expectMount(PluginComposer.Completion({}))
    : s

const loaded = (value: Question) =>
  Effect.map(HtmlScene.make(QuestionCardNoDeps, {}), s => composing(s.subscription(reading, QuestionCardMessage.Read({ questions: [value] })), [value]))

describe('the question card draft', () => {
  it.effect('a half-typed answer and choice come back after the page refreshes', () =>
    Effect.gen(function* () {
      globalThis.localStorage.clear()
      const first = yield* loaded(question())
      first
        .childEmit(RadioGroup, 'choices:q-1', RadioGroupEvents.Picked({ value: 'Yes' }))
        .fireElement(PluginComposer.Editor, Locator.attr('aria-label', 'Your answer'), 'draft-input', { value: 'next week' })
        .expect(Locator.attr('data-question-choice', 'Yes'))
        .toHaveAttribute('aria-checked', 'true')

      const refreshed = yield* loaded(question())
      refreshed
        .expect(Locator.attr('data-question-choice', 'Yes'))
        .toHaveAttribute('aria-checked', 'true')
        .click(Locator.attr('data-question-submit', 'q-1'))
        .expectHas(AnswerQuestion.make({ id: 'q-1', draft: { selected: ['Yes'], custom: 'next week' } }))
        .resolve(
          AnswerQuestion,
          QuestionCardMessage.Loaded({
            questions: [question({ status: 'answered', answer: { selected: ['Yes'], custom: 'next week', by: 'person:alice', at: 1_796_490_060_000 } })],
          }),
        )
      assert.isNull(globalThis.localStorage.getItem('notrecode.question-card.draft.q-1'), 'sending the answer clears the saved draft')
    }),
  )

  it.effect('a settled question leaves no saved draft behind', () =>
    Effect.gen(function* () {
      globalThis.localStorage.setItem('notrecode.question-card.draft.q-1', JSON.stringify({ selected: ['Yes'], custom: 'old' }))
      const settled = yield* loaded(question({ status: 'answered', answer: { selected: ['Yes'], custom: null, by: 'person:alice', at: 1_796_490_060_000 } }))
      settled.expect(Locator.attr('data-answer')).toHaveText('Answered: Yes')
      assert.isNull(globalThis.localStorage.getItem('notrecode.question-card.draft.q-1'), 'a settled question drops its draft')
    }),
  )
})
