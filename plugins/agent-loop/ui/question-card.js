// The ask-the-user card under a `questions.ask` tool row (timeline.card:questions.ask), reimplementing the question
// composer of @dshfiles/user-questions and the sandboxed preview of @dshfiles/html-render (MIT, React): the question,
// its options as toggles, an optional typed answer, Submit and Skip, and the preview HTML in a sandboxed frame (scripts
// allowed, no same origin, no network). The slot passes { threadId, callId }. Answering stays a person's click: nothing
// here answers on its own.
export default api => effectUi(api)

const shapes = api => {
  const { Schema } = api
  const Option = Schema.Struct({ label: Schema.String, description: Schema.optionalKey(Schema.String), preview: Schema.optionalKey(Schema.String) })
  const Question = Schema.Struct({
    id: Schema.String,
    question: Schema.String,
    options: Schema.Array(Option),
    multiSelect: Schema.Boolean,
    allowCustom: Schema.Boolean,
    preview: Schema.NullOr(Schema.String),
    status: Schema.Literals(['open', 'answered', 'skipped', 'withdrawn', 'expired']),
    answer: Schema.NullOr(Schema.Struct({ selected: Schema.Array(Schema.String), custom: Schema.NullOr(Schema.String) })),
    // The agent's reading of the person's own reply, waiting for their confirmation (never the answer by itself).
    proposal: Schema.optionalKey(Schema.Struct({ messageId: Schema.String, selected: Schema.Array(Schema.String), custom: Schema.NullOr(Schema.String) })),
  })
  const State = Schema.Struct({
    question: Schema.NullOr(Question),
    selected: Schema.Array(Schema.String),
    custom: Schema.String,
    typing: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  return { Question, State, decodeQuestion: Schema.decodeUnknownOption(Question) }
}

/** The question as it stands after a read or an answer, or why it could not be read: `{ question }` or `{ error }`. */
const settled = (api, decodeQuestion, effect, what) =>
  api.Effect.match(effect, {
    onSuccess: output => {
      const question = decodeQuestion(output)
      return question._tag === 'Some' ? { question: question.value } : { error: 'The question had an unexpected shape; reload the page.' }
    },
    onFailure: error => ({ error: `${error?.message ?? `The question could not be ${what}`}. ${error?.hint ?? 'Retry in a moment.'}` }),
  })

/**
 * What `questions.answer` takes: a skip sends nothing chosen, an empty typed answer is left out, and confirming the
 * agent's proposal sends that message's id instead of the choices (the one press that makes a reply an answer).
 */
const answerInput = ({ id, selected, custom, fromMessageId }) => {
  const input = { id, selected }
  const text = custom.trim()
  if (text !== '') input.custom = text
  if (fromMessageId !== undefined) input.fromMessageId = fromMessageId
  return input
}

/** A toggle: a single-choice question keeps one label, a multiple-choice one adds or drops it. */
const toggled = (state, label) => {
  const on = state.selected.includes(label)
  const multi = state.question?.multiSelect === true
  return on ? state.selected.filter(each => each !== label) : multi ? [...state.selected, label] : [label]
}

// The preview may run scripts, but only in an opaque origin with no network: it cannot reach the page, the kernel or the web.
// The page's theme tokens are values here, since custom properties do not cross into another document; `:where(body)`
// keeps the page's own CSS winning. Same policy as the artifacts card's page frame (`plugins/artifacts/src/ui/sandboxed-page.ts`).
const themeFallbacks = {
  '--notre-color-bg': 'Canvas',
  '--notre-color-bg-raised': 'Canvas',
  '--notre-color-fg': 'CanvasText',
  '--notre-color-fg-muted': 'GrayText',
  '--notre-color-border': 'ButtonBorder',
  '--notre-color-accent': 'Highlight',
  '--notre-font-sans': 'system-ui, sans-serif',
  '--notre-font-mono': 'ui-monospace, monospace',
}
const themeDocument = () => {
  const root = globalThis.document?.documentElement
  const style = root === undefined ? undefined : globalThis.getComputedStyle(root)
  const declarations = Object.entries(themeFallbacks)
    .map(([name, fallback]) => `${name}: ${style?.getPropertyValue(name).trim() || fallback}`)
    .join(';')
  const scheme = root?.dataset['scheme'] ?? 'light dark'
  return (
    `<style>:root{${declarations}}html{color-scheme:${scheme}}` +
    `:where(body){margin:0;background:var(--notre-color-bg);color:var(--notre-color-fg);font:14px var(--notre-font-sans)}</style>`
  )
}
const previewDocument = html =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">${themeDocument()}${html}`

// One surface (DESIGN.md principle 15): the card is the only box. Its options are plain rows with a radio or check mark,
// the typed answer is one small field inside the card's padding and the actions end the card on its right, as DSH's
// Start thread dialog draws its choices (flat-UI council, round 1). Inline styles have no media query, so a target's height reads
// `--notre-touch-target` (44 px under a finger, base.css).
const target = 'var(--notre-touch-target, 32px)'
const hairline = '1px solid var(--notre-color-border)'
const box = {
  margin: '4px 0 8px',
  border: hairline,
  borderRadius: 'var(--notre-radius-lg, 6px)',
  background: 'var(--notre-color-bg-raised)',
  color: 'var(--notre-color-fg)',
  overflow: 'hidden',
}
const prompt = { margin: '0', padding: '12px 12px 6px', fontWeight: '500', whiteSpace: 'pre-wrap' }
const choice = pressed => ({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '10px',
  width: '100%',
  minHeight: target,
  margin: '0',
  padding: '6px 12px',
  textAlign: 'left',
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  border: '0',
  borderRadius: '0',
  background: pressed ? 'var(--notre-color-bg-active)' : 'transparent',
})
// The mark: a ring for one choice, a square for several, filled in the accent when picked.
const mark = (pressed, multi) => ({
  flex: 'none',
  boxSizing: 'border-box',
  width: '16px',
  height: '16px',
  marginTop: '2px',
  borderRadius: multi ? 'var(--notre-radius-xs, 2px)' : '50%',
  border: pressed ? `${multi ? 8 : 5}px solid var(--notre-color-accent)` : '1.5px solid var(--notre-color-field-edge, var(--notre-color-border))',
})
const choiceText = { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: '0' }
const choiceNote = { color: 'var(--notre-color-fg-muted)', fontSize: '12px' }
const footer = { display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '8px 12px 12px', flexWrap: 'wrap' }
// Answer is the inverse primary once there is something to send, and a quiet outline until then.
const action = ({ primary, ready }) => ({
  minHeight: target,
  minWidth: '44px',
  padding: '0 12px',
  font: 'inherit',
  fontSize: '13px',
  fontWeight: '500',
  borderRadius: 'var(--notre-radius-md, 4px)',
  border: primary && ready ? '1px solid var(--notre-color-fg)' : hairline,
  background: primary && ready ? 'var(--notre-color-fg)' : 'transparent',
  color: primary && ready ? 'var(--notre-color-bg)' : primary ? 'var(--notre-color-fg-subtle, var(--notre-color-fg-muted))' : 'inherit',
  cursor: ready ? 'pointer' : 'default',
})
const frame = { display: 'block', width: '100%', border: hairline, borderRadius: 'var(--notre-radius-md, 4px)', background: 'var(--notre-color-bg)' }
const previewStyle = { ...frame, width: 'calc(100% - 24px)', height: '320px', margin: '0 12px 8px' }
const optionPreviewStyle = { ...frame, width: 'calc(100% - 50px)', height: '200px', margin: '0 12px 8px 38px' }
// The field sits in the card's hairline at rest and darkens to the field edge while it has the caret, as Linear's
// comment box does; an inline style has no `:focus`, so the card tracks it.
const customStyle = typing => ({
  display: 'block',
  boxSizing: 'border-box',
  width: 'calc(100% - 24px)',
  minHeight: target,
  maxHeight: '160px',
  margin: '6px 12px 0',
  padding: '6px 8px',
  font: 'inherit',
  fontSize: '13px',
  lineHeight: '1.4',
  color: 'inherit',
  border: typing ? '1px solid var(--notre-color-fg-muted)' : hairline,
  borderRadius: 'var(--notre-radius-md, 4px)',
  background: 'var(--notre-color-bg)',
  resize: 'none',
  fieldSizing: 'content',
  outline: 'none',
})
const settledLine = { margin: '0', padding: '0 12px 12px', color: 'var(--notre-color-fg-muted)' }
const alertLine = { margin: '0', padding: '0 12px 12px', color: 'var(--notre-color-danger-ink, var(--notre-color-fg))' }

const answered = question => {
  if (question.status === 'open') return null
  if (question.status === 'withdrawn') return 'Withdrawn without an answer'
  if (question.status !== 'answered') return question.status === 'skipped' ? 'Skipped' : 'Expired without an answer'
  const parts = [...(question.answer?.selected ?? []), ...(question.answer?.custom ? [`“${question.answer.custom}”`] : [])]
  return `Answered: ${parts.join(', ')}`
}

const effectUi = api => {
  const { Schema, Effect } = api
  const { Question, State, decodeQuestion } = shapes(api)
  const Message = api.ui.UiSchema.TaggedEnum({
    Loaded: { question: Question },
    Failed: { error: Schema.String },
    Toggled: { label: Schema.String },
    Typed: { text: Schema.String },
    Typing: { on: Schema.Boolean },
    Submitted: {},
    Skipped: {},
    UseReply: { messageId: Schema.String },
  })
  const Events = api.ui.UiSchema.TaggedEnum({})
  const toMessage = result => ('question' in result ? Message.Loaded({ question: result.question }) : Message.Failed({ error: result.error }))

  class Load extends api.ui.Command.Service()('question-card/Load', { args: {}, success: Message }) {}
  class Answer extends api.ui.Command.Service()('question-card/Answer', {
    args: { id: Schema.String, selected: Schema.Array(Schema.String), custom: Schema.String, fromMessageId: Schema.optionalKey(Schema.String) },
    success: Message,
  }) {}
  const load = Load.toLayer(
    Effect.succeed(() =>
      api.params.use(params =>
        Effect.map(
          settled(api, decodeQuestion, api.invoke('questions.get', { threadId: params.threadId ?? '', callId: params.callId ?? '' }), 'read'),
          toMessage,
        ),
      ),
    ),
  )
  const answer = Answer.toLayer(
    Effect.succeed(input => Effect.map(settled(api, decodeQuestion, api.invoke('questions.answer', answerInput(input)), 'answered'), toMessage)),
  )

  const send = ($, skip) => {
    const question = $.model.question
    if (question === null || $.model.busy) return $
    return $.evolve({ busy: true, error: null }).run(
      Answer.make({ id: question.id, selected: skip ? [] : $.model.selected, custom: skip ? '' : $.model.custom }),
    )
  }

  // The agent read the person's own reply as the answer: one press confirms it, and `questions.answer` checks that the
  // message is theirs, in this thread, for this question.
  const confirmReply = ($, messageId) => {
    const question = $.model.question
    if (question === null || $.model.busy) return $
    return $.evolve({ busy: true, error: null }).run(Answer.make({ id: question.id, selected: [], custom: '', fromMessageId: messageId }))
  }

  const Card = api.html.Html.component({ name: 'QuestionCard', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ question: null, selected: [], custom: '', typing: false, busy: false, error: null }).run(Load.make()),
    update: {
      Loaded: ($, { question }) => $.evolve({ question, busy: false, error: null }),
      Failed: ($, { error }) => $.evolve({ busy: false, error }),
      Toggled: ($, { label }) => $.evolve({ selected: toggled($.model, label) }),
      Typed: ($, { text }) => $.evolve({ custom: text }),
      Typing: ($, { on }) => $.evolve({ typing: on }),
      Submitted: $ => send($, false),
      Skipped: $ => send($, true),
      UseReply: ($, { messageId }) => confirmReply($, messageId),
    },
    view: (h, state) => {
      const question = state.question
      if (question === null)
        return h.section
          .attr('data-question', 'loading')
          .style(box)
          .children(state.error === null ? h.p.style(prompt).children('Question…') : h.p.attr('role', 'alert').style(alertLine).children(state.error))
      const done = answered(question)
      const multi = question.multiSelect
      const unanswerable = state.busy || (state.selected.length === 0 && state.custom.trim() === '')
      const row = ({ pressed, label, note }) => [
        h.span.attr('aria-hidden', 'true').style(mark(pressed, multi)),
        h.span
          .style(choiceText)
          .children(h.span.style({ fontWeight: '500' }).children(label), ...(note === undefined ? [] : [h.span.style(choiceNote).children(note)])),
      ]
      return h.section
        .attr('data-question', question.status)
        .attr('data-touch-targets', '')
        .attr('aria-label', 'Question from the agent')
        .style(box)
        .children(
          h.p.style(prompt).children(question.question),
          ...(question.preview === null
            ? []
            : [h.iframe.attr('aria-label', 'Preview').attr('sandbox', 'allow-scripts').attr('srcdoc', previewDocument(question.preview)).style(previewStyle)]),
          done !== null
            ? h.p.attr('data-answer', '').style(settledLine).children(done)
            : h.div.children(
                h.div
                  .attr('role', multi ? 'group' : 'radiogroup')
                  .attr('aria-label', 'Choices')
                  .style({ paddingBottom: '4px' })
                  .children(
                    ...(question.proposal === undefined
                      ? []
                      : [
                          h.button
                            .attr('type', 'button')
                            .attr('aria-label', 'Use this reply as the answer')
                            .attr('data-question-use-reply', question.proposal.messageId)
                            .disabled(state.busy)
                            .on('click', () => Message.UseReply({ messageId: question.proposal.messageId }))
                            .style(choice(true))
                            .children(
                              ...row({
                                pressed: true,
                                label: 'Use this reply',
                                note: [...question.proposal.selected, ...(question.proposal.custom === null ? [] : [`“${question.proposal.custom}”`])].join(
                                  ', ',
                                ),
                              }),
                            ),
                        ]),
                    ...question.options.flatMap(option => {
                      const pressed = state.selected.includes(option.label)
                      return [
                        h.button
                          .key(option.label)
                          .attr('type', 'button')
                          .attr('aria-pressed', pressed ? 'true' : undefined)
                          .on('click', Message.Toggled({ label: option.label }))
                          .style(choice(pressed))
                          .children(...row({ pressed, label: option.label, note: option.description })),
                        ...(option.preview === undefined
                          ? []
                          : [
                              h.iframe
                                .key(`preview:${option.label}`)
                                .attr('aria-label', `Preview: ${option.label}`)
                                .attr('sandbox', 'allow-scripts')
                                .attr('srcdoc', previewDocument(option.preview))
                                .style(optionPreviewStyle),
                            ]),
                      ]
                    }),
                  ),
                ...(question.allowCustom
                  ? [
                      h.textarea
                        .attr('aria-label', 'Your answer')
                        .attr('placeholder', question.options.length === 0 ? 'Your answer' : 'Or type your own answer')
                        .attr('rows', '1')
                        .value(state.custom)
                        .on('input', ({ value }) => Message.Typed({ text: value }))
                        .on('focus', Message.Typing({ on: true }))
                        .on('blur', Message.Typing({ on: false }))
                        .style(customStyle(state.typing)),
                    ]
                  : []),
                h.div.style(footer).children(
                  h.button
                    .attr('type', 'button')
                    .disabled(state.busy)
                    .on('click', Message.Skipped())
                    .style(action({ primary: false, ready: !state.busy }))
                    .children('Skip'),
                  h.button
                    .attr('type', 'button')
                    .disabled(unanswerable)
                    .on('click', Message.Submitted())
                    .style(action({ primary: true, ready: !unanswerable }))
                    .children(state.busy ? 'Sending…' : 'Answer'),
                ),
              ),
          ...(state.error === null ? [] : [h.p.attr('role', 'alert').style(alertLine).children(state.error)]),
        )
    },
  })
  return { component: Card.pipe(api.ui.Component.provide([load, answer])), events: Events }
}
