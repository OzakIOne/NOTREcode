import { Component, Subscription } from '@effect/ui'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { fileInput } from '@notrecode/threads/web/answer-files'
import { ImageGallery } from '@notrecode/threads/web/image-gallery-component'
import { AskNumbers } from '@notrecode/web-plugin/ask-card'
import { SandboxedPage } from '@notrecode/web-plugin/sandboxed-page'
import { Effect } from 'effect'
import type { Question } from '../src/question-contracts.ts'
import { QuestionPictures } from '../src/question-pictures.ts'
import { AnswerQuestion, AnswerQuestions, FocusMessageBox, QuestionCardMessage, QuestionCardNoDeps, SubmitForm } from '../src/ui/question-card.ts'

/**
 * A question opened large from its card: it answers the card's own draft, sends only on Enter or its button, goes through
 * a form one question at a time, and its pictures open in the gallery and give the focus back.
 */

const reading = Subscription.keyOf('questions', [0])
const address = Subscription.keyOf('review', [])
const picture = (bytes: string) => `<img src="data:image/png;base64,${bytes}" alt="">`

const question = (over: Partial<Question> = {}): Question => ({
  id: 'q-1',
  askedBy: 'agent:coder',
  recipient: 'person:alice',
  threadId: 't-1',
  question: 'Which spacing?',
  options: [
    { label: 'Close', preview: picture('AAAA') },
    { label: 'Airy', preview: picture('BBBB') },
  ],
  multiSelect: false,
  allowCustom: false,
  preview: null,
  status: 'open',
  answer: null,
  links: [],
  createdAt: 1_796_490_000_000,
  expiresAt: 1_796_491_800_000,
  ...over,
})
const second = question({ id: 'q-2', question: 'Which font?', options: [{ label: 'Inter' }, { label: 'System' }], createdAt: 1_796_490_000_001 })

const card = (...questions: ReadonlyArray<Question>) =>
  Effect.map(HtmlScene.make(QuestionCardNoDeps, {}), scene => {
    const s = scene.subscription(reading, QuestionCardMessage.Read({ questions, thread: 't-1', place: 'composer', panel: 'p1' }))
    const frames = questions.flatMap(each => each.options.flatMap(option => (option.preview == null ? [] : [{ label: option.label, html: option.preview }])))
    const framed = frames.reduce(
      (next, { label, html }) =>
        next.expectMount(SandboxedPage.drawn({ label: `Preview: ${label}`, html: QuestionPictures.whole(html, 200), fit: { min: 48, max: 200 } })),
      s,
    )
    return questions.length > 1
      ? questions.reduce((next, { id }) => next.expectMount(fileInput({ id })), framed)
      : framed.expectMount(fileInput({})).expectMount(AskNumbers({}))
  })
const large = (id: string) => Locator.attr('data-question-large', id)
const shown = Locator.attr('data-question-window')
const choices = Locator.attr('data-question-large-choices')
const send = Locator.attr('data-question-large-send')

describe('a question opened large', () => {
  it.effect('a number picks and shows that choice, nothing is sent until Enter', () =>
    Effect.gen(function* () {
      const s = yield* card(question())
      s.click(large('q-1'))
        .expect(shown)
        .toHaveAttribute('data-question-window', 'q-1')
        .expect(Locator.attr('data-question-place'))
        .toBeAbsent()
        .expect(send)
        .toBeDisabled()
        .fire(choices, 'keydown', { key: '2' })
        .expect(Locator.attr('data-question-stage'))
        .toHaveAttribute('data-question-stage', 'Airy')
        .fire(choices, 'keydown', { key: 'Enter' })
        .expect(shown)
        .toBeAbsent()
        .resolve(SubmitForm, QuestionCardMessage.Submitted())
        .expectHas(AnswerQuestion.make({ id: 'q-1', draft: { selected: ['Airy'], custom: '' } }))
        .resolve(FocusMessageBox, Component.noop)
        .resolve(AnswerQuestion, QuestionCardMessage.Loaded({ questions: [], thread: 't-1', place: 'composer' }))
    }),
  )

  it.effect('closed, it keeps the pick on the card, and Back closes it too', () =>
    Effect.gen(function* () {
      const s = yield* card(question())
      s.click(large('q-1'))
        .fire(choices, 'keydown', { key: '1' })
        .subscription(address, QuestionCardMessage.LargeUrl({ question: '', restored: false }))
        .expect(shown)
        .toBeAbsent()
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-question-kept', 'q-1'))
        .toHaveText('Close')
        .click(Locator.attr('data-question-submit', 'q-1'))
        .expectHas(AnswerQuestion.make({ id: 'q-1', draft: { selected: ['Close'], custom: '' } }))
        .resolve(AnswerQuestion, QuestionCardMessage.Loaded({ questions: [], thread: 't-1', place: 'composer' }))
    }),
  )

  it.effect('in a form it goes to the next question without an answer, then sends them together', () =>
    Effect.gen(function* () {
      const s = yield* card(question(), second)
      // Open large is the thread line's, which counts its press on the composer channel: the card hears it there.
      s.subscription(Subscription.keyOf('line', 'p1'), QuestionCardMessage.OpenedLarge({ id: 'q-1' }))
        .expect(Locator.attr('data-question-place'))
        .toHaveText('Question 1 of 2')
        .click(Locator.attr('data-question-large-skip'))
        .expect(shown)
        .toHaveAttribute('data-question-window', 'q-2')
        .fire(choices, 'keydown', { key: '1' })
        .click(send)
        .expect(shown)
        .toBeAbsent()
        .resolve(SubmitForm, QuestionCardMessage.Submitted())
        .expectHas(
          AnswerQuestions.make({
            entries: [
              { id: 'q-1', draft: { selected: [], custom: '' }, skip: true },
              { id: 'q-2', draft: { selected: ['Inter'], custom: '' }, skip: false },
            ],
          }),
        )
        .resolve(FocusMessageBox, Component.noop)
        .resolve(AnswerQuestions, QuestionCardMessage.Loaded({ questions: [], thread: 't-1', place: 'composer' }))
    }),
  )

  it.effect('a picture opens the gallery with every picture of the question, and closing it leaves the question', () =>
    Effect.gen(function* () {
      const s = yield* card(question())
      s.click(Locator.attr('data-question-picture', '1'))
        .childEmit(ImageGallery, 'gallery:q-1', { _tag: 'Stepped', delta: 1 })
        .childEmit(ImageGallery, 'gallery:q-1', { _tag: 'Closed' })
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(Locator.attr('data-question-answer', 'q-1'))
        .toExist()
    }),
  )
})
