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
// keeps the page's own CSS winning. Same policy as the artifacts card's page frame (`plugins/artifacts/ui/render-card.js`).
const themeFallbacks = {
  '--mao-color-bg': 'Canvas',
  '--mao-color-bg-raised': 'Canvas',
  '--mao-color-fg': 'CanvasText',
  '--mao-color-fg-muted': 'GrayText',
  '--mao-color-border': 'ButtonBorder',
  '--mao-color-accent': 'Highlight',
  '--mao-font-sans': 'system-ui, sans-serif',
  '--mao-font-mono': 'ui-monospace, monospace',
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
    `:where(body){margin:0;background:var(--mao-color-bg);color:var(--mao-color-fg);font:14px var(--mao-font-sans)}</style>`
  )
}
const previewDocument = html =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">${themeDocument()}${html}`

const box = {
  margin: '4px 0 8px',
  padding: '12px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '8px',
  background: 'var(--mao-color-bg)',
  color: 'var(--mao-color-fg)',
}
const choice = pressed => ({
  display: 'block',
  width: '100%',
  minHeight: '44px',
  margin: '4px 0',
  padding: '8px 12px',
  textAlign: 'left',
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  borderRadius: '6px',
  border: `1px solid ${pressed ? 'var(--mao-color-accent, var(--mao-color-fg))' : 'var(--mao-color-border)'}`,
  background: pressed ? 'var(--mao-color-bg-subtle, transparent)' : 'transparent',
})
const action = {
  minHeight: '44px',
  minWidth: '44px',
  padding: '0 16px',
  font: 'inherit',
  borderRadius: '6px',
  border: '1px solid var(--mao-color-border)',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
}
const previewStyle = { width: '100%', height: '320px', border: '1px solid var(--mao-color-border)', borderRadius: '6px', background: 'var(--mao-color-bg)' }
const optionPreviewStyle = {
  width: '100%',
  height: '200px',
  marginTop: '4px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: '6px',
  background: 'var(--mao-color-bg)',
}
const customStyle = { width: '100%', minHeight: '44px', marginTop: '4px', font: 'inherit', boxSizing: 'border-box' }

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
    init: $ => $.set({ question: null, selected: [], custom: '', busy: false, error: null }).run(Load.make()),
    update: {
      Loaded: ($, { question }) => $.evolve({ question, busy: false, error: null }),
      Failed: ($, { error }) => $.evolve({ busy: false, error }),
      Toggled: ($, { label }) => $.evolve({ selected: toggled($.model, label) }),
      Typed: ($, { text }) => $.evolve({ custom: text }),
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
          .children(state.error === null ? 'Question…' : h.p.attr('role', 'alert').children(state.error))
      const done = answered(question)
      return h.section
        .attr('data-question', question.status)
        .attr('aria-label', 'Question from the agent')
        .style(box)
        .children(
          h.p.style({ margin: '0 0 8px', fontWeight: '600', whiteSpace: 'pre-wrap' }).children(question.question),
          ...(question.preview === null
            ? []
            : [h.iframe.attr('aria-label', 'Preview').attr('sandbox', 'allow-scripts').attr('srcdoc', previewDocument(question.preview)).style(previewStyle)]),
          done !== null
            ? h.p.attr('data-answer', '').children(done)
            : h.div
                .attr('role', question.multiSelect ? 'group' : 'radiogroup')
                .attr('aria-label', 'Choices')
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
                            h.strong.children('Use this reply'),
                            h.span
                              .style({ display: 'block', color: 'var(--mao-color-fg-muted)' })
                              .children(
                                [...question.proposal.selected, ...(question.proposal.custom === null ? [] : [`“${question.proposal.custom}”`])].join(', '),
                              ),
                          ),
                      ]),
                  ...question.options.map(option =>
                    h.div
                      .key(option.label)
                      .style({ margin: '4px 0' })
                      .children(
                        h.button
                          .key(option.label)
                          .attr('type', 'button')
                          .attr('aria-pressed', state.selected.includes(option.label) ? 'true' : undefined)
                          .on('click', Message.Toggled({ label: option.label }))
                          .style(choice(state.selected.includes(option.label)))
                          .children(
                            h.strong.children(option.label),
                            ...(option.description === undefined
                              ? []
                              : [h.span.style({ display: 'block', color: 'var(--mao-color-fg-muted)' }).children(option.description)]),
                          ),
                        ...(option.preview === undefined
                          ? []
                          : [
                              h.iframe
                                .attr('aria-label', `Preview: ${option.label}`)
                                .attr('sandbox', 'allow-scripts')
                                .attr('srcdoc', previewDocument(option.preview))
                                .style(optionPreviewStyle),
                            ]),
                      ),
                  ),
                  ...(question.allowCustom
                    ? [
                        h.textarea
                          .attr('aria-label', 'Your answer')
                          .attr('placeholder', question.options.length === 0 ? 'Your answer' : 'Or type your own answer')
                          .attr('rows', '2')
                          .value(state.custom)
                          .on('input', ({ value }) => Message.Typed({ text: value }))
                          .style(customStyle),
                      ]
                    : []),
                  h.div.style({ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }).children(
                    h.button
                      .attr('type', 'button')
                      .disabled(state.busy || (state.selected.length === 0 && state.custom.trim() === ''))
                      .on('click', Message.Submitted())
                      .style(action)
                      .children(state.busy ? 'Sending…' : 'Answer'),
                    h.button.attr('type', 'button').disabled(state.busy).on('click', Message.Skipped()).style(action).children('Skip'),
                  ),
                ),
          ...(state.error === null ? [] : [h.p.attr('role', 'alert').children(state.error)]),
        )
    },
  })
  return { component: Card.pipe(api.ui.Component.provide([load, answer])), events: Events }
}
