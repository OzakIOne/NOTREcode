// A stand-in for `claude -p` that only asks questions: the question-line browser test needs a form of several questions
// above the box, and nothing else from the agent-runtimes fake. Stream-json in and out, as the real CLI speaks it: a user
// line starts a turn, `AskUserQuestion` is a `can_use_tool` control request, and its control response ends the turn.
// Any other prompt answers with one line of text, so a test that sends one does not hang.

const questions = {
  'ask batch': [
    {
      question: 'Which database?',
      header: 'Database',
      multiSelect: false,
      options: [{ label: 'SQLite', description: 'the file on disk' }, { label: 'Postgres' }],
    },
    { question: 'Which runtime?', header: 'Runtime', multiSelect: false, options: [{ label: 'Node' }, { label: 'Bun' }] },
    { question: 'Which cache?', header: 'Cache', multiSelect: false, options: [{ label: 'Memory' }, { label: 'Disk' }] },
  ],
  // A long first question with four options, and a second with three: the card of two that the fit test measures.
  'ask long': [
    {
      question:
        'Which pipeline should the release use to build the fleet images and publish them to every host once the gate is green and the notes are written?',
      header: 'Pipeline',
      multiSelect: false,
      options: [{ label: 'Alpha' }, { label: 'Beta' }, { label: 'Gamma' }, { label: 'Delta' }],
    },
    {
      question: 'Which cache should the release use?',
      header: 'Cache',
      multiSelect: false,
      options: [{ label: 'Memory' }, { label: 'Disk' }, { label: 'Remote' }],
    },
  ],
  'ask single': [{ question: 'Ship the release?', header: 'Release', multiSelect: false, allowCustom: true, options: [{ label: 'Yes' }, { label: 'No' }] }],
}

const session = 'sess-ask'
let named = 0
const write = line => {
  const tagged = line.type === 'assistant' || line.type === 'user' ? { uuid: `line-${++named}`, ...line } : line
  process.stdout.write(`${JSON.stringify(tagged)}\n`)
}
const result = () =>
  write({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: session, usage: { input_tokens: 10, output_tokens: 5 } })

const textOf = line =>
  (Array.isArray(line.message?.content) ? line.message.content : [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')

let buffer = ''
let pending = null
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let at = buffer.indexOf('\n')
  while (at >= 0) {
    const line = JSON.parse(buffer.slice(0, at))
    buffer = buffer.slice(at + 1)
    if (line.type === 'user') {
      const text = textOf(line)
      const key = Object.keys(questions).find(prompt => text.includes(prompt))
      write({ type: 'system', subtype: 'init', session_id: session, model: 'claude-sonnet-4-5' })
      if (key === undefined) {
        write({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text: 'ok' }] } })
        result()
      } else {
        const input = { questions: questions[key] }
        write({ type: 'assistant', session_id: session, message: { content: [{ type: 'tool_use', id: 'toolu-q', name: 'AskUserQuestion', input }] } })
        pending = response => {
          const answers = response.response?.response?.updatedInput?.answers ?? {}
          write({
            type: 'user',
            session_id: session,
            message: { content: [{ type: 'tool_result', tool_use_id: 'toolu-q', content: JSON.stringify(answers), is_error: false }] },
          })
          write({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text: `answers:${JSON.stringify(answers)}` }] } })
          result()
        }
        write({
          type: 'control_request',
          request_id: 'req-q',
          request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'toolu-q', input },
        })
      }
    }
    if (line.type === 'control_response' && pending !== null) {
      pending(line)
      pending = null
    }
    at = buffer.indexOf('\n')
  }
})
