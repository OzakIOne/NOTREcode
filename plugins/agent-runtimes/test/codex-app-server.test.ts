import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { questionsAnswer, questionsList } from '@maocode/agent-loop/questions'
import type { ExternalEvent } from '@maocode/agent-runtime-contracts'
import { Kernel } from '@maocode/kernel'
import { runsApprove, runsGet, runsWatch } from '@maocode/runs'
import { approvalsPlugin } from '@maocode/tools-core'
import { Effect, FileSystem, Option, Path, Schema, type Scope, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import {
  builtinProtocols,
  codexAppServerProtocol,
  codexAppServerThread,
  type CodexAppServerOptions,
  type CodexAppServerSession,
  type PermissionRequest,
} from '../src/protocols.ts'
import type { CliQuestion } from '../src/process.ts'
import { messagesOf, scratch, session, sessionMarkers, textOf, threadWith, threadWithScreenshot } from './harness.ts'

/**
 * The recorded shapes of `codex app-server` (`plugins/ai-accounts/src/drivers.ts:328`,
 * `plugins/agent-runtimes/README.md`). The fake server (`fixtures/codex-app-server/fake-app-server.mjs`)
 * answers them and reports what it received, so no real Codex process and no subscription is involved.
 */
const fixtureOf = (path: Path.Path) => path.fromFileUrl(new URL('./fixtures/codex-app-server/fake-app-server.mjs', import.meta.url))

/**
 * One app-server on a scratch workspace: the fixture as the CLI, one process for the whole session, still alive when
 * the test's scope closes so a second turn reuses it.
 */
const serverOf = (
  options: {
    readonly mode?: ReadonlyArray<string>
    readonly threadId?: string | null
    readonly fullAccess?: boolean
    readonly permissions?: CodexAppServerOptions['permissions']
    readonly question?: CodexAppServerOptions['question']
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-codex-app-server-' })
    return yield* codexAppServerThread({
      spawner,
      binary: process.execPath,
      extraArgs: [yield* fixtureOf(path), ...(options.mode ?? [])],
      cwd,
      threadId: options.threadId ?? null,
      fullAccess: options.fullAccess ?? false,
      permissions: options.permissions,
      question: options.question,
    })
  })

const eventsOfTurn = (session: CodexAppServerSession, prompt: string) => Stream.runCollect(session.turn(prompt))

const textsOf = (events: ReadonlyArray<ExternalEvent>) => events.flatMap(event => (event._tag === 'Text' ? [event.text] : []))

const tagsOf = (events: ReadonlyArray<ExternalEvent>) => events.map(event => event._tag)

/**
 * A case that spawns the fake app-server: a real process per session, so it gets the budget of a boot plus one
 * process, not the unit default (harness `spawns`).
 */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 20_000)

const pidOf = (text: string) => {
  const match = /pid:(\d+)/.exec(text)
  assert.isNotNull(match, `expected ${text} to carry the server pid`)
  return match === null ? '' : match[1]
}

describe('codex app-server: one process per thread', () => {
  live('runs two turns on the one process and the one thread the first turn started', () =>
    Effect.gen(function* () {
      const session = yield* serverOf()
      const first = yield* eventsOfTurn(session, 'first')
      const second = yield* eventsOfTurn(session, 'second')
      // Each answer carries what the server received: one `thread/start`, a growing turn count, one pid.
      assert.match(textsOf(first).join('\n'), /prompt:first thread:thr_1 threads:1 resumes:0 turn:1/)
      assert.match(textsOf(second).join('\n'), /prompt:second thread:thr_1 threads:1 resumes:0 turn:2/)
      const [firstText = ''] = textsOf(first)
      const [secondText = ''] = textsOf(second)
      assert.strictEqual(pidOf(secondText), pidOf(firstText), 'the second turn must reuse the process the first started')
      assert.deepStrictEqual(tagsOf(first), ['Session', 'Text', 'ToolCall', 'ToolResult', 'Usage'])
      assert.deepStrictEqual(first[0], { _tag: 'Session', sessionId: 'thr_1' })
      assert.deepStrictEqual(first[4], {
        _tag: 'Usage',
        provider: 'codex',
        model: null,
        inputTokens: 120,
        outputTokens: 30,
        cachedTokens: 20,
        costMicros: 0,
      })
      assert.strictEqual(session.threadId, 'thr_1')
    }),
  )

  live('resumes the stored thread id instead of starting a thread', () =>
    Effect.gen(function* () {
      const session = yield* serverOf({ threadId: 'thr_stored' })
      const events = yield* eventsOfTurn(session, 'again')
      assert.deepStrictEqual(events[0], { _tag: 'Session', sessionId: 'thr_stored' })
      assert.match(textsOf(events).join('\n'), /thread:thr_stored threads:0 resumes:1 turn:1/)
      assert.strictEqual(session.threadId, 'thr_stored')
    }),
  )

  live('opens the thread read-only under an approval policy that never asks', () =>
    Effect.gen(function* () {
      const session = yield* serverOf()
      const started = yield* eventsOfTurn(session, 'first')
      // The server reports the policy it was opened with: under Codex's own default the first command asks.
      // Read-only, because this transport answers an approval ask with a decline: a thread it cannot park a write on is
      // opened where the write is denied instead.
      assert.match(textsOf(started).join('\n'), /approval:never sandbox:read-only/)
      const resumed = yield* Effect.scoped(
        Effect.gen(function* () {
          const again = yield* serverOf({ threadId: 'thr_stored' })
          return yield* eventsOfTurn(again, 'again')
        }),
      )
      // A resumed thread carries the same policy: the server would ask on this process too.
      assert.match(textsOf(resumed).join('\n'), /approval:never sandbox:read-only/)
    }),
  )

  live('opens a full-access thread unsandboxed, on start and on resume', () =>
    Effect.gen(function* () {
      const session = yield* serverOf({ fullAccess: true })
      assert.match(textsOf(yield* eventsOfTurn(session, 'first')).join('\n'), /approval:never sandbox:danger-full-access/)
      const resumed = yield* Effect.scoped(
        Effect.gen(function* () {
          const again = yield* serverOf({ threadId: 'thr_stored', fullAccess: true })
          return yield* eventsOfTurn(again, 'again')
        }),
      )
      // The explicit opt-out is unchanged: a thread whose mode lets every tool run unasked is not sandboxed at all.
      assert.match(textsOf(resumed).join('\n'), /approval:never sandbox:danger-full-access/)
    }),
  )

  live('answers the approval request the server sends, so the turn settles', () =>
    Effect.gen(function* () {
      const session = yield* serverOf({ mode: ['--fake-approval'] })
      const events = yield* eventsOfTurn(session, 'listed')
      // The server only finishes the turn once it has the client's decision, and the decision is a decline.
      assert.deepStrictEqual(tagsOf(events), ['Session', 'Text', 'ToolCall', 'ToolResult', 'Usage'])
      assert.match(textsOf(events).join('\n'), /decision:decline/)
    }),
  )

  live('asks maocode for each call the server asks about, under the policy that asks, and answers with the decision', () =>
    Effect.gen(function* () {
      const asked: Array<PermissionRequest> = []
      const session = yield* serverOf({
        mode: ['--fake-approval'],
        permissions: { edits: false, ask: request => Effect.sync(() => asked.push(request)).pipe(Effect.as(true)) },
      })
      const text = textsOf(yield* eventsOfTurn(session, 'listed')).join('\n')
      // `ask`: Codex asks before any command it does not trust, in a sandbox that writes nothing unasked (t3code's
      // approval-required mode).
      assert.match(text, /approval:untrusted sandbox:read-only/)
      assert.match(text, /decision:accept/)
      assert.deepStrictEqual(asked, [
        { callId: 'item_1_2', tool: 'shell', input: { command: 'ls', cwd: '/work', reason: 'fake codex app-server: run ls in the workspace' } },
      ])
    }),
  )

  live('lets file edits run unasked in auto-edit, and declines what the person refused', () =>
    Effect.gen(function* () {
      const session = yield* serverOf({ mode: ['--fake-approval'], permissions: { edits: true, ask: () => Effect.succeed(false) } })
      const text = textsOf(yield* eventsOfTurn(session, 'listed')).join('\n')
      assert.match(text, /approval:on-request sandbox:workspace-write/)
      assert.match(text, /decision:decline/)
    }),
  )

  live('grants a sandbox escalation in the shape Codex reads, and grants nothing when the person refuses', () =>
    Effect.gen(function* () {
      const asked: Array<PermissionRequest> = []
      const granted = yield* serverOf({
        mode: ['--fake-permissions'],
        permissions: { edits: false, ask: request => Effect.sync(() => asked.push(request)).pipe(Effect.as(true)) },
      })
      // codex-cli 0.174 `PermissionsRequestApprovalResponse`: the permissions granted and their scope, not `{ decision }`.
      assert.include(
        textsOf(yield* eventsOfTurn(granted, 'escalate')).join('\n'),
        'decision:{"permissions":{"fileSystem":{"write":["/work/out"]}},"scope":"turn"}',
      )
      assert.strictEqual(asked[0]?.tool, 'permissions')
      assert.deepInclude(asked[0]?.input ?? {}, { reason: 'write outside the sandbox' })
      const refused = yield* Effect.scoped(
        Effect.flatMap(serverOf({ mode: ['--fake-permissions'], permissions: { edits: false, ask: () => Effect.succeed(false) } }), session =>
          eventsOfTurn(session, 'escalate'),
        ),
      )
      assert.include(textsOf(refused).join('\n'), 'decision:{"permissions":{},"scope":"turn"}')
    }),
  )

  live('asks request_user_input as a question per prompt, never a secret one, and answers by question id', () =>
    Effect.gen(function* () {
      const asked: Array<CliQuestion> = []
      const session = yield* serverOf({
        mode: ['--fake-user-input'],
        question: question => Effect.sync(() => asked.push(question)).pipe(Effect.as({ selected: ['both'], custom: null })),
      })
      assert.include(textsOf(yield* eventsOfTurn(session, 'style')).join('\n'), 'decision:{"answers":{"q1":{"answers":["both"]}}}')
      assert.deepStrictEqual(asked, [
        {
          question: 'Style: Trim both ends?',
          options: [
            { label: 'both', description: 'trim()' },
            { label: 'start', description: 'trimStart()' },
          ],
          allowCustom: false,
        },
      ])
      // Nobody to ask: an empty answer, so the turn goes on instead of waiting.
      const unanswered = yield* Effect.scoped(Effect.flatMap(serverOf({ mode: ['--fake-user-input'] }), again => eventsOfTurn(again, 'style')))
      assert.include(textsOf(unanswered).join('\n'), 'decision:{"answers":{}}')
    }),
  )

  live('fills an MCP server’s one-field form from a question, typed as the field asks', () =>
    Effect.gen(function* () {
      const asked: Array<CliQuestion> = []
      const session = yield* serverOf({
        mode: ['--fake-elicitation'],
        question: question => Effect.sync(() => asked.push(question)).pipe(Effect.as({ selected: [], custom: '42' })),
      })
      assert.include(textsOf(yield* eventsOfTurn(session, 'issue')).join('\n'), 'decision:{"action":"accept","content":{"issue":42}}')
      assert.deepStrictEqual(asked, [{ question: 'tracker asks: Which issue?', options: [], allowCustom: true }])
      const unanswered = yield* Effect.scoped(Effect.flatMap(serverOf({ mode: ['--fake-elicitation'] }), again => eventsOfTurn(again, 'issue')))
      assert.include(textsOf(unanswered).join('\n'), 'decision:{"action":"cancel","content":null}')
    }),
  )

  live('answers a request it does not know with a JSON-RPC error, so the turn never waits on it', () =>
    Effect.gen(function* () {
      const session = yield* serverOf({ mode: ['--fake-unknown-request'] })
      assert.include(
        textsOf(yield* eventsOfTurn(session, 'call')).join('\n'),
        'decision:{"error":{"code":-32601,"message":"maocode cannot answer item/tool/call"}}',
      )
    }),
  )

  live('fails a turn the server died under, with the restart hint', () =>
    Effect.gen(function* () {
      const session = yield* serverOf({ mode: ['--fake-crash'] })
      const failure = yield* Effect.flip(Stream.runCollect(session.turn('first')))
      assert.strictEqual(failure._tag, 'ExternalAgentFailure')
      assert.match(failure.message, /codex app-server stopped before it completed the turn/)
      // The recovery path names the run and the server, never a dead end.
      assert.match(failure.hint, /agent\.run/)
      assert.match(failure.hint, /app-server/)
    }),
  )
})

describe('codex app-server protocol', () => {
  const eventsOf = (line: typeof Schema.Json.Type) => {
    const parsed = codexAppServerProtocol.parseLine(JSON.stringify(line))
    assert.isTrue(Option.isSome(parsed), `expected ${JSON.stringify(line)} to be recognized`)
    return Option.isSome(parsed) ? parsed.value : []
  }

  it('maps the turn notifications to the runtime events', () => {
    assert.deepStrictEqual(
      eventsOf({ method: 'item/completed', params: { threadId: 'thr_1', turnId: 't', item: { id: 'i1', type: 'agentMessage', text: 'done' } } }),
      [{ _tag: 'Text', text: 'done' }],
    )
    assert.deepStrictEqual(
      eventsOf({
        method: 'item/completed',
        params: { threadId: 'thr_1', turnId: 't', item: { id: 'i2', type: 'reasoning', summary: ['weighing'], content: [] } },
      }),
      [{ _tag: 'Reasoning', text: 'weighing' }],
    )
    assert.deepStrictEqual(
      eventsOf({
        method: 'item/completed',
        params: {
          threadId: 'thr_1',
          turnId: 't',
          item: { id: 'i3', type: 'commandExecution', command: 'ls', aggregatedOutput: 'README.md', exitCode: 1, status: 'failed' },
        },
      }),
      [
        { _tag: 'ToolCall', callId: 'i3', tool: 'shell', input: { command: 'ls' } },
        { _tag: 'ToolResult', callId: 'i3', output: { output: 'README.md', exitCode: 1, status: 'failed' }, isError: true },
      ],
    )
    assert.deepStrictEqual(
      eventsOf({
        method: 'item/completed',
        params: {
          threadId: 'thr_1',
          turnId: 't',
          item: { id: 'i4', type: 'mcpToolCall', server: 'github', tool: 'search', arguments: { q: 'x' }, status: 'completed' },
        },
      }),
      [
        { _tag: 'ToolCall', callId: 'i4', tool: 'github/search', input: { q: 'x' } },
        { _tag: 'ToolResult', callId: 'i4', output: { result: null, error: null, status: 'completed' }, isError: false },
      ],
    )
    assert.deepInclude(
      eventsOf({
        method: 'item/completed',
        params: {
          threadId: 'thr_1',
          turnId: 't',
          item: { id: 'i5', type: 'mcpToolCall', server: 'maocode', tool: 'tools.search', result: { content: [] }, error: null, status: 'completed' },
        },
      })[1] ?? {},
      { _tag: 'ToolResult', isError: false },
      'an explicit `error: null` is a success',
    )
  })

  it('reads the thread it started, the usage a turn spent and the error it reported', () => {
    assert.deepStrictEqual(eventsOf({ method: 'thread/started', params: { threadId: 'thr_1' } }), [{ _tag: 'Session', sessionId: 'thr_1' }])
    // Recorded from codex-cli 0.174 (2026-12-07), two turns on one thread: `turn/completed` carries no usage; each model
    // response reports `thread/tokenUsage/updated`, whose `total` is the whole thread's and `last` that response's own.
    const updated = (total: number, last: number, cached: number, output: number) => ({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'thr_1',
        turnId: 't',
        tokenUsage: {
          total: { totalTokens: total, inputTokens: total, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
          last: {
            totalTokens: last + output,
            inputTokens: last,
            cachedInputTokens: cached,
            cacheWriteInputTokens: 0,
            outputTokens: output,
            reasoningOutputTokens: 0,
          },
        },
      },
    })
    assert.deepStrictEqual(eventsOf(updated(31_035, 31_035, 6_912, 106)), [
      { _tag: 'Usage', provider: 'codex', model: null, inputTokens: 31_035, outputTokens: 106, cachedTokens: 6_912, costMicros: 0 },
    ])
    // The second turn spends its own response, not the thread's 63 268 so far.
    assert.deepStrictEqual(eventsOf(updated(63_268, 32_233, 30_848, 48)), [
      { _tag: 'Usage', provider: 'codex', model: null, inputTokens: 32_233, outputTokens: 48, cachedTokens: 30_848, costMicros: 0 },
    ])
    assert.deepStrictEqual(eventsOf({ method: 'turn/completed', params: { threadId: 'thr_1', turn: { id: 't', status: 'completed' } } }), [])
    assert.deepStrictEqual(eventsOf({ method: 'error', params: { threadId: 'thr_1', error: { message: 'sandbox refused the command' } } }), [
      { _tag: 'Failure', message: 'sandbox refused the command' },
    ])
    const [refused] = eventsOf({ method: 'error', params: { threadId: 'thr_1', error: { message: 'model_not_in_accessible_catalog' } } }) ?? []
    assert.match(refused?._tag === 'Failure' ? refused.message : '', /codex --version.*update Codex/)
  })

  it('leaves a reply, an unknown method and a plain line unhandled', () => {
    assert.isTrue(Option.isNone(codexAppServerProtocol.parseLine(JSON.stringify({ id: 1, result: { userAgent: 'codex' } }))))
    assert.isTrue(Option.isNone(codexAppServerProtocol.parseLine(JSON.stringify({ method: 'item/started', params: {} }))))
    assert.isTrue(Option.isNone(codexAppServerProtocol.parseLine('Warning: something')))
    assert.isTrue(Option.isNone(codexAppServerProtocol.parseLine('')))
  })

  it('is one of the protocols a boot resolves, so a profile can name it', () => {
    // `protocols.ts` promises a profile selects it by naming `codex-app-server`: the registry reads this list.
    assert.include(
      builtinProtocols.map(protocol => protocol.id),
      'codex-app-server',
    )
  })

  it('names the server it launches', () => {
    assert.strictEqual(codexAppServerProtocol.id, 'codex-app-server')
    assert.strictEqual(codexAppServerProtocol.binary, 'codex')
    assert.deepStrictEqual(codexAppServerProtocol.args({ prompt: 'hi', sessionId: null, fullAccess: false }), ['app-server'])
  })
})

describe('codex app-server: a runtime that names the protocol', () => {
  live('a turn reaches the server as turn/start and its answer lands in the thread', () =>
    Effect.flatMap(scratch, dirs =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fixture = yield* fixtureOf(path)
        return yield* session(
          {
            ...dirs,
            mode: 'protocols',
            providers: [
              {
                definition: {
                  id: 'codex-app',
                  description: 'Codex through its app-server.',
                  protocol: 'codex-app-server',
                  binary: process.execPath,
                  args: [fixture],
                },
                protocols: [],
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('hello app-server')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex-app', wait: true })
            assert.strictEqual(started.state, 'completed')
            const messages = yield* messagesOf(threadId)
            // The fake answers with what it received: the prompt on a `turn/start`, on the thread `thread/start` opened.
            assert.match(textOf(messages), /prompt:[^]*hello app-server[^]*thread:thr_1 threads:1 resumes:0 turn:1/)
            assert.deepStrictEqual(sessionMarkers(messages), ['thr_1'])
          }),
        )
      }),
    ),
  )

  live('the built-in codex runtime parks the call Codex asks about in ask mode, instead of a read-only exec that cannot ask', () =>
    Effect.flatMap(scratch, dirs =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fixture = yield* fixtureOf(path)
        return yield* session(
          {
            ...dirs,
            mode: 'protocols',
            plugins: [approvalsPlugin({ defaultMode: 'ask' })],
            providers: [
              {
                // The `codex` protocol every installation's codex runtime names (`codex exec`), not the opt-in app-server one.
                definition: { id: 'codex', description: 'Codex.', protocol: 'codex', binary: process.execPath, args: [fixture, '--fake-approval'] },
                protocols: [],
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('make greet() trim its input')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', reasoningEffort: 'high' })
            // The first state the run settles in or parks on: quality session 2026-12-09 #2 saw `completed`, with the
            // CLI's own "I need approval" text and nothing `runs approve` could answer.
            const [first] = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.map(entry => (entry.event._tag === 'Lifecycle' ? entry.event.state : null)),
              Stream.filter(state => state === 'waitingApproval' || state === 'completed' || state === 'failed' || state === 'cancelled'),
              Stream.take(1),
              Stream.runCollect,
            )
            assert.strictEqual(first, 'waitingApproval')
            const parked = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(parked.pendingApproval?.request?.tool, 'shell')
            yield* kernel.invoke(runsApprove, { runId: started.runId })
            yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
              Stream.take(1),
              Stream.runDrain,
            )
            const text = textOf(yield* messagesOf(threadId))
            assert.match(text, /approval:untrusted sandbox:read-only[^]*decision:accept/)
            // The turn's effort still reaches the CLI, as `codex exec` took it.
            assert.match(text, /config:model_reasoning_effort="high"/)
          }),
        )
      }),
    ),
  )

  live('a codex turn with a pasted picture in ask mode hands the file to the app-server, not to a read-only exec', () =>
    Effect.flatMap(scratch, dirs =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fixture = yield* fixtureOf(path)
        return yield* session(
          {
            ...dirs,
            mode: 'protocols',
            plugins: [approvalsPlugin({ defaultMode: 'ask' })],
            providers: [{ definition: { id: 'codex', description: 'Codex.', protocol: 'codex', binary: process.execPath, args: [fixture] }, protocols: [] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWithScreenshot
            const run = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
            assert.strictEqual(run.state, 'completed')
            // One `localImage` part, whose file existed in the workspace while the server read it.
            assert.match(textOf(yield* messagesOf(threadId)), /images:1\/1 prompt:[^]*approval:untrusted sandbox:read-only/)
          }),
        )
      }),
    ),
  )

  const questionSession = (use: Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>) =>
    Effect.flatMap(scratch, dirs =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fixture = yield* fixtureOf(path)
        return yield* session(
          {
            ...dirs,
            mode: 'protocols',
            plugins: [approvalsPlugin({ defaultMode: 'ask' })],
            providers: [
              {
                definition: { id: 'codex', description: 'Codex.', protocol: 'codex', binary: process.execPath, args: [fixture, '--fake-user-input'] },
                protocols: [],
              },
            ],
          },
          use,
        )
      }),
    )

  /** The run's states as its journal records them, from its start: each lifecycle step once. */
  const statesUntil = (runId: string, last: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      return yield* kernel.stream(runsWatch, { runId }).pipe(
        Stream.map(entry => (entry.event._tag === 'Lifecycle' ? entry.event.state : null)),
        Stream.filter(state => state !== null),
        Stream.takeUntil(state => state === last),
        Stream.runCollect,
      )
    })

  live('a question Codex asks mid-turn parks the run on its card until the person answers it, then runs on', () =>
    questionSession(
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const threadId = yield* threadWith('tidy greet()')
        const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex' })
        yield* statesUntil(started.runId, 'waitingApproval')
        // The same "needs you" state an approval gives, and the card names the question.
        const parked = yield* kernel.invoke(runsGet, { runId: started.runId })
        assert.strictEqual(parked.state, 'waitingApproval')
        assert.strictEqual(parked.pendingApproval?.request?.tool, 'question')
        // Parked means asked: the card reads the question once, so it must already be there (no retry).
        const [open] = yield* kernel.invoke(questionsList, { threadId })
        assert.strictEqual(open?.question, 'codex asks: Style: Trim both ends?')
        yield* kernel.invoke(questionsAnswer, { id: open?.id ?? '', selected: ['start'] })
        assert.deepStrictEqual(yield* statesUntil(started.runId, 'completed'), ['queued', 'running', 'waitingApproval', 'running', 'completed'])
        assert.include(textOf(yield* messagesOf(threadId)), 'decision:{"answers":{"q1":{"answers":["start"]}}}')
      }),
    ),
  )

  live('deciding the question’s card instead withdraws the question and the CLI gets no answer', () =>
    questionSession(
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const threadId = yield* threadWith('tidy greet()')
        const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex' })
        yield* statesUntil(started.runId, 'waitingApproval')
        yield* kernel.invoke(questionsList, { threadId }).pipe(Effect.repeat({ until: questions => questions.length > 0 }))
        yield* kernel.invoke(runsApprove, { runId: started.runId })
        yield* statesUntil(started.runId, 'completed')
        assert.include(textOf(yield* messagesOf(threadId)), 'decision:{"answers":{"q1":{"answers":[]}}}')
        const [asked] = yield* kernel.invoke(questionsList, { threadId, status: 'all' })
        assert.strictEqual(asked?.status, 'withdrawn')
      }),
    ),
  )

  live('a call the server asks about waits on the run’s approval card, and the approval reaches the same process', () =>
    Effect.flatMap(scratch, dirs =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fixture = yield* fixtureOf(path)
        return yield* session(
          {
            ...dirs,
            mode: 'protocols',
            plugins: [approvalsPlugin({ defaultMode: 'ask' })],
            providers: [
              {
                definition: {
                  id: 'codex-app',
                  description: 'Codex through its app-server.',
                  protocol: 'codex-app-server',
                  binary: process.execPath,
                  args: [fixture, '--fake-approval'],
                },
                protocols: [],
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('list the files')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex-app' })
            // The run's journal says when it asks: no sleep, no poll of our own.
            yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval'),
              Stream.take(1),
              Stream.runDrain,
            )
            const parked = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(parked.pendingApproval?.request?.tool, 'shell')
            assert.strictEqual(parked.pendingApproval?.request?.agent, 'codex-app')
            yield* kernel.invoke(runsApprove, { runId: started.runId })
            const settled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
              Stream.take(1),
              Stream.runCollect,
            )
            assert.lengthOf(settled, 1)
            // The fake server finishes the turn with the decision it was handed, on the process that asked.
            assert.match(textOf(yield* messagesOf(threadId)), /approval:untrusted sandbox:read-only[^]*decision:accept/)
          }),
        )
      }),
    ),
  )
})
