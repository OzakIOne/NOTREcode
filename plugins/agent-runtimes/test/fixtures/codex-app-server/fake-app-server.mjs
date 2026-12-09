// A stand-in for `codex app-server`: newline-delimited JSON-RPC over stdio, one process per thread. It answers the
// recorded handshake (`initialize`, `initialized`), starts a thread (`thread/start`) or attaches the stored one
// (`thread/resume`), then runs one `turn/start` at a time and reports it with `item/*` and `turn/completed`
// notifications (the shapes `plugins/ai-accounts/src/drivers.ts:328` records for the first two requests and
// `plugins/agent-runtimes/README.md` maps for the rest). No real Codex call, so no subscription is spent.
//
// Every answer carries what the server actually received: `threads` is how many `thread/start` requests it saw,
// `resumes` the `thread/resume` ones, `turn` the turn number, `approval`/`sandbox` the policy the thread was opened
// with, `pid` this process and `config` the `-c` overrides it started with, so a test proves from the events the
// runtime posts that two turns shared one process and one thread. `--fake-crash` exits 1 after the first item of a turn, the way a sandbox or a state directory stops the
// real server mid-turn. `--fake-approval` asks `item/commandExecution/requestApproval` mid-turn and finishes the turn
// only once the client answers, the way the real server under an approval policy does.
const argv = process.argv.slice(2)

const crashes = argv.includes('--fake-crash')
const asksApproval = argv.includes('--fake-approval')
/**
 * The other requests the real server sends mid-turn, one per flag, each with the reply the turn's report prints:
 * `--fake-permissions` a sandbox escalation (`item/permissions/requestApproval`), `--fake-user-input` a
 * `request_user_input` question, `--fake-elicitation` an MCP server's one-field form, `--fake-unknown-request` a
 * method no client implements.
 */
const otherRequests = {
  '--fake-permissions': {
    method: 'item/permissions/requestApproval',
    params: { cwd: '/work', reason: 'write outside the sandbox', permissions: { fileSystem: { write: ['/work/out'] } } },
  },
  '--fake-user-input': {
    method: 'item/tool/requestUserInput',
    params: {
      isBlocking: true,
      questions: [
        {
          id: 'q1',
          header: 'Style',
          question: 'Trim both ends?',
          isOther: false,
          isSecret: false,
          options: [
            { label: 'both', description: 'trim()' },
            { label: 'start', description: 'trimStart()' },
          ],
        },
        { id: 'q2', header: 'Token', question: 'Paste the token', isOther: true, isSecret: true, options: null },
      ],
    },
  },
  '--fake-elicitation': {
    method: 'mcpServer/elicitation/request',
    params: {
      serverName: 'tracker',
      mode: 'form',
      message: 'Which issue?',
      requestedSchema: { type: 'object', properties: { issue: { type: 'integer', title: 'Issue number' } }, required: ['issue'] },
    },
  },
  '--fake-unknown-request': { method: 'item/tool/call', params: { tool: 'nothing', arguments: {} } },
}
const otherRequest = Object.entries(otherRequests).find(([flag]) => argv.includes(flag))?.[1]
// Started as `codex exec` instead of `app-server`: a headless turn with no channel to ask, whose escalation asks fail
// inside the CLI, so it ends having asked maocode nothing (quality session 2026-12-09 #2).
if (argv.includes('exec')) process.exit(0)

/** The `-c key=value` overrides it was started with: the config a turn handed the server. */
const overrides = argv.flatMap((arg, index) => (argv[index - 1] === '-c' ? [arg] : []))

/** The log of what this process was asked, as the answers below report it. */
const seen = { threads: 0, resumes: 0, turns: 0, approval: 'unset', sandbox: 'unset' }

/** Requests this process sent and has no answer to yet, by id. */
const pending = new Map()

/** The approval request id, so an answer to any other id is not mistaken for it. */
const approvalRequestId = 9

const write = message => process.stdout.write(`${JSON.stringify(message)}\n`)

const notify = (method, params) => write({ method, params })

const completedItem = (threadId, turnId, item) => notify('item/completed', { threadId, turnId, item })

/** The thread policy the client asked for, which one answer reports back. */
const rememberPolicy = params => {
  seen.approval = params?.approvalPolicy ?? 'unset'
  seen.sandbox = params?.sandbox ?? 'unset'
}

/** The pictures the last `turn/start` carried as `localImage` parts, and how many of those files exist. */
const pictures = { sent: 0, present: 0 }
const fs = process.getBuiltinModule('fs')

const report = (threadId, prompt) =>
  `images:${pictures.sent}/${pictures.present} prompt:${prompt} thread:${threadId} threads:${seen.threads} resumes:${seen.resumes} turn:${seen.turns} approval:${seen.approval} sandbox:${seen.sandbox} pid:${process.pid} config:${overrides.join(';')}`

const finishTurn = (threadId, turnId, prompt, decision) => {
  completedItem(threadId, turnId, { id: `item_${seen.turns}_1`, type: 'agentMessage', text: `${report(threadId, prompt)} decision:${decision}` })
  completedItem(threadId, turnId, {
    id: `item_${seen.turns}_2`,
    type: 'commandExecution',
    command: 'ls',
    aggregatedOutput: 'README.md',
    exitCode: 0,
    status: 'completed',
  })
  // codex-cli 0.174: spend per model response on `thread/tokenUsage/updated`, nothing on `turn/completed`.
  const last = { totalTokens: 150, inputTokens: 120, cachedInputTokens: 20, outputTokens: 30, reasoningOutputTokens: 5 }
  notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: { ...last, inputTokens: 120 * seen.turns }, last } })
  notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
}

const runTurn = (id, params) => {
  seen.turns += 1
  const threadId = String(params.threadId)
  const turnId = `turn_${seen.turns}`
  const images = (params.input ?? []).filter(part => part.type === 'localImage')
  pictures.sent = images.length
  pictures.present = images.filter(part => fs.existsSync(part.path)).length
  const prompt = (params.input ?? [])
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n')
  write({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
  notify('item/started', { threadId, turnId, item: { id: `item_${seen.turns}_0`, type: 'agentMessage', text: '' } })
  if (otherRequest !== undefined) {
    // The reply as JSON, whatever its shape: the test reads the exact answer the client wrote.
    pending.set(approvalRequestId, (_decision, message) =>
      finishTurn(threadId, turnId, prompt, JSON.stringify(message.result ?? { error: message.error ?? null })),
    )
    write({ id: approvalRequestId, method: otherRequest.method, params: { threadId, turnId, itemId: `item_${seen.turns}_2`, ...otherRequest.params } })
    return
  }
  if (asksApproval) {
    // The turn stops here until the client decides: a server that waits for an approval nobody answers hangs the turn.
    pending.set(approvalRequestId, answer => finishTurn(threadId, turnId, prompt, answer))
    // An `id` as well as a `method`: the client answers this one, and the turn waits until it does.
    write({
      id: approvalRequestId,
      method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId, itemId: `item_${seen.turns}_2`, command: 'ls', cwd: '/work', reason: 'fake codex app-server: run ls in the workspace' },
    })
    return
  }
  if (crashes) {
    process.stderr.write('fake codex app-server: sandbox setup failed\n')
    process.exit(1)
  }
  finishTurn(threadId, turnId, prompt, 'none')
}

const handle = line => {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === undefined && pending.has(message.id)) {
    // An answer to a request this process sent: `{ decision }` for an approval, whatever else it said spelled out.
    const settle = pending.get(message.id)
    pending.delete(message.id)
    settle(message.result?.decision ?? `unreadable:${JSON.stringify(message)}`, message)
    return
  }
  if (message.method === 'initialize') {
    write({ id: message.id, result: { userAgent: 'fake-codex-app-server/0.1.0' } })
    return
  }
  if (message.method === 'initialized') return
  if (message.method === 'thread/start') {
    seen.threads += 1
    rememberPolicy(message.params)
    const threadId = `thr_${seen.threads}`
    write({ id: message.id, result: { thread: { id: threadId } } })
    notify('thread/started', { threadId })
    return
  }
  if (message.method === 'thread/resume') {
    seen.resumes += 1
    rememberPolicy(message.params)
    write({ id: message.id, result: { thread: { id: message.params.threadId } } })
    return
  }
  if (message.method === 'turn/start') {
    runTurn(message.id, message.params)
    return
  }
  // A request this fake does not know: the client sent something the recorded protocol does not have.
  write({ id: message.id, error: { code: -32601, message: `fake codex app-server: unknown method ${message.method}` } })
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let end = buffer.indexOf('\n')
  while (end >= 0) {
    handle(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    end = buffer.indexOf('\n')
  }
})
// The client stops the server by killing it, never by closing its input; this is only the half-open case.
process.stdin.on('end', () => process.exit(0))
