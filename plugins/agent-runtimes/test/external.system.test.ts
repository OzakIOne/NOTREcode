import { assert, describe } from '@effect/vitest'
import { agentInterrupt, agentRun, agentsGet, agentSteer, agentsList } from '@maocode/agent-loop'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { inboxList } from '@maocode/inbox/contracts'
import { usageReport, usageThread } from '@maocode/observability'
import { JournalError, runsApprove, runsGet, runsList, runsStart, runsWatch } from '@maocode/runs'
import { approvalsPlugin } from '@maocode/tools-core'
import { messagesSend, messagesWatch, type Message, threadsModel } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Stream } from 'effect'
import { harnessProcesses } from '../src/index.ts'
import { agentOscKind } from '../src/notification.ts'
import { findPart, live, messagesOf, sessionMarkers, spawns, textOf, threadWith, withSession } from './harness.ts'

const claudeTurnKind = 'agent.external.claude-code'

/**
 * Holds the first `runs.start` of one agent kind before the journal records the row, so a second caller can arrive while
 * the turn is claimed and its run does not exist yet. The rest of the runs of that kind start normally.
 */
const heldFirstStart = (options: { readonly kind: string; readonly entered: Deferred.Deferred<string>; readonly release: Deferred.Deferred<void> }) => {
  let held = false
  return definePlugin({
    id: 'test-held-first-start',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsStart).around({
        name: 'hold-first-start',
        wrap: next => input => {
          if (input.kind !== options.kind || held) return next(input)
          held = true
          return Effect.gen(function* () {
            yield* Deferred.succeed(options.entered, input.runId ?? 'unnamed')
            yield* Deferred.await(options.release)
            return yield* next(input)
          })
        },
      }),
    ]),
  })
}

/** Refuses the first `runs.start` of one agent kind with a typed journal error, before any row exists. */
const refusedFirstStart = (kind: string) => {
  let refused = false
  return definePlugin({
    id: 'test-refused-first-start',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsStart).around({
        name: 'refuse-first-start',
        wrap: next => input => {
          if (input.kind !== kind || refused) return next(input)
          refused = true
          return Effect.fail(new JournalError({ operation: 'runs.start', message: 'the journal is closed', hint: 'Retry once it is writable.' }))
        },
      }),
    ]),
  })
}

/**
 * Whether the hang CLI said it is awake. A watch subscribes after the run starts, so a message the CLI already wrote
 * arrives in its snapshot, not as a delta: a case reads both.
 */
const saysWorking = (messages: ReadonlyArray<Message>) =>
  messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text.includes('working')))

/** How many times the thread's text sent a prompt to a CLI: one per turn that actually spawned one. */
const promptsIn = (text: string) => text.split('prompt:').length - 1

describe.concurrent('external agent runtimes', () => {
  live(
    'agent.steer on an external run: next-step starts the follow-up turn on the same CLI session, now is refused with a way out',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first task')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          const refused = yield* Effect.flip(kernel.invoke(agentSteer, { runId: first.runId, text: 'right now', mode: 'now' }))
          assert.strictEqual(refused._tag, 'SteerUnsupported')
          const steer = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'and a follow-up' })
          assert.deepInclude(steer, { delivered: 'new-run', mode: 'next-step' })
          assert.notStrictEqual(steer.runId, first.runId)
          const followUp = yield* kernel.stream(runsWatch, { runId: steer.runId }).pipe(
            Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
            Stream.runHead,
          )
          assert.isTrue(followUp._tag === 'Some')
          const text = textOf(yield* messagesOf(threadId))
          assert.include(text, 'prompt:and a follow-up resume:sess-1', 'the steering message is the next turn, resuming the CLI session')
        }),
      ),
    spawns(2),
  )

  live(
    'a terminal notification escape the CLI prints becomes one neutral inbox row for the user, sourced to the agent and thread',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('notify-me when done')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.strictEqual(started.state, 'completed', 'the escape does not break the JSON stream')
          const inbox = yield* kernel.invoke(inboxList, { thread: threadId })
          const row = inbox.items.find(item => item.notification?.kind === agentOscKind.id)
          assert.deepInclude(row, { title: 'Claude Code', body: 'waiting for you', thread: threadId })
          assert.deepStrictEqual(row?.notification?.subject, { kind: 'agent', id: 'claude-code', thread: threadId })
          assert.notInclude(textOf(yield* messagesOf(threadId)), '\u001b')
        }),
      ),
    spawns(1),
  )

  live(
    'runs claude-code in the thread workspace: posts text and tool messages, records usage, stores the session',
    () =>
      withSession('claude', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const threadId = yield* threadWith('read the readme')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.isTrue(started.started)
          assert.strictEqual(started.state, 'completed')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: started.runId })).kind, 'agent.external.claude-code')

          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, 'prompt:read the readme resume:none')
          assert.include(text, 'done')
          // The prompt says its own cwd: the CLI ran in the thread's workspace root, not the harness's.
          const workspace = yield* fs.realPath(dirs.workspace)
          assert.include(text, `cwd:${workspace}`)
          // PWD names that same directory: a CLI reading it (opencode does) must not start in the terminal's directory.
          assert.include(text, `pwd:${dirs.workspace}`)
          assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'toolu-1', tool: 'Read', input: { path: 'README.md' } })
          assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
            _tag: 'ToolResult',
            callId: 'toolu-1',
            output: { text: 'file body' },
            isError: false,
          })
          assert.deepStrictEqual(sessionMarkers(messages), ['sess-1'])

          const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
          const group = usage.groups.find(entry => entry.key === threadId)
          assert.deepInclude(group, { calls: 1, inputTokens: 140, cachedTokens: 20, outputTokens: 30, costMicros: 12_000, estimatedCalls: 0 })
          assert.deepInclude(yield* kernel.invoke(usageThread, { threadId }), { turns: 1, steps: 1 })

          const agents = yield* kernel.invoke(agentsList, {})
          assert.include(
            agents.map(agent => agent.id),
            'claude-code',
          )
          assert.strictEqual((yield* kernel.invoke(agentsGet, { id: 'claude-code' })).model, null)

          // Nothing new waits: the contract tells the caller to post a message instead of spawning a second CLI.
          const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true }))
          assert.strictEqual(empty._tag, 'NothingToRun')
        }),
      ),
    spawns(1),
  )

  live(
    'asks the person before a Write on the run’s approval card, and the answer reaches the CLI that asked',
    () =>
      withSession(
        'claude',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('write hello')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval'),
              Stream.take(1),
              Stream.runDrain,
            )
            const parked = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(parked.pendingApproval?.request?.tool, 'Write')
            yield* kernel.invoke(runsApprove, { runId: started.runId })
            yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
              Stream.take(1),
              Stream.runDrain,
            )
            // The CLI ran in the mode that asks, got `allow` on its stdin, and only then finished its turn.
            assert.include(textOf(yield* messagesOf(threadId)), 'permission:allow mode:default')
          }),
        { plugins: [approvalsPlugin({ defaultMode: 'ask' })] },
      ),
    spawns(1),
  )

  live(
    'records a turn whose stream ends with two result lines once: the process ledger, subagent work included',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('background-agent')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })).state, 'completed')
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
          // 12 uncached + 142 648 cache reads + 78 097 cache writes is the whole prompt; 1 911 output is more than the two
          // segments' 479 + 354, because the ledger also counts the subagent.
          assert.deepInclude(
            usage.groups.find(entry => entry.key === threadId),
            { inputTokens: 220_757, cachedTokens: 142_648, outputTokens: 1_911, costMicros: 14_735 },
          )
        }),
      ),
    spawns(1),
  )

  live(
    'the thread shows the model the CLI reported, once: a second turn on the same model records no change',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          const report = yield* kernel.invoke(threadsModel, { thread: threadId })
          assert.deepStrictEqual(report.current, { model: 'claude-sonnet-4-5', provider: 'claude-code', effort: null })
          assert.deepStrictEqual(
            report.changes.map(change => [change.reason, change.to.model, change.detail]),
            [['initial', 'claude-sonnet-4-5', null]],
          )
        }),
      ),
    spawns(2),
  )

  live(
    'resumes the CLI session on the next turn and sends only the new messages',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, 'prompt:first resume:none')
          assert.include(text, 'prompt:second resume:sess-1')
          assert.deepStrictEqual(sessionMarkers(messages), ['sess-1'], 'the session marker is written once, not per turn')
        }),
      ),
    spawns(2),
  )

  live(
    'runs codex: shell tool calls and results are informational messages, usage is recorded',
    () =>
      withSession('codex', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('list the files')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
          assert.strictEqual(started.state, 'completed')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: started.runId })).kind, 'agent.external.codex')
          assert.include(
            (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
            'codex',
          )
          const messages = yield* messagesOf(threadId)
          assert.include(textOf(messages), 'prompt:list the files resume:none')
          assert.deepInclude(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'item-1', tool: 'shell', input: { command: 'ls' } })
          assert.deepInclude(findPart(messages, 'ToolResult'), { _tag: 'ToolResult', callId: 'item-1', isError: false })
          assert.deepStrictEqual(sessionMarkers(messages), ['thr-1'])
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
          assert.deepInclude(
            usage.groups.find(entry => entry.key === 'codex'),
            { calls: 1, inputTokens: 100, cachedTokens: 10, outputTokens: 25 },
          )
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'again' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
          const again = yield* messagesOf(threadId)
          assert.include(textOf(again), 'prompt:again resume:thr-1')
          // The resumed turn reported the session's 200 so far: only its own 100 is new.
          assert.deepInclude(
            (yield* kernel.invoke(usageReport, { groupBy: 'model' })).groups.find(entry => entry.key === 'codex'),
            { calls: 2, inputTokens: 200, cachedTokens: 20, outputTokens: 50 },
          )
          assert.deepStrictEqual(sessionMarkers(again), ['thr-1'], 'the session total rides beside the marker, not as a new one')
          assert.deepInclude(yield* kernel.invoke(usageThread, { threadId }), { turns: 2, steps: 2 })
        }),
      ),
    spawns(2),
  )

  live(
    'resume: false always starts a fresh CLI session',
    () =>
      withSession('claude-fresh', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          const text = textOf(yield* messagesOf(threadId))
          assert.include(text, 'prompt:first resume:none')
          assert.include(text, 'prompt:second resume:none', 'a fresh session is not resumed from the thread marker')
        }),
      ),
    spawns(2),
  )

  live(
    'claude-code and codex load side by side: each turn runs on its own kind, and interrupt reaches the runtime that owns the run',
    () =>
      withSession('hang-with-codex', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const codexThread = yield* threadWith('list the files')
          const codex = yield* kernel.invoke(agentRun, { threadId: codexThread, agent: 'codex', wait: true })
          assert.strictEqual(codex.state, 'completed')
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: codex.runId })).kind, 'agent.external.codex')

          const claudeThread = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId: claudeThread, agent: 'claude-code' })
          const working = yield* kernel.stream(messagesWatch, { thread: claudeThread }).pipe(
            Stream.filter(event => saysWorking(event._tag === 'Delta' ? [event.message] : event.messages)),
            Stream.runHead,
          )
          assert.isTrue(working._tag === 'Some')
          yield* kernel.invoke(agentInterrupt, { runId: started.runId })
          const cancelled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'cancelled'),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(cancelled._tag === 'Some', 'the claude-code CLI was killed although codex also wraps agent.interrupt')
        }),
      ),
    spawns(2) + 5_000,
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withSession('hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
          assert.isTrue(started.started)
          const working = yield* Deferred.make<void>()
          const watch = yield* Effect.forkChild(
            kernel
              .stream(messagesWatch, { thread: threadId })
              .pipe(
                Stream.runForEach(event =>
                  saysWorking(event._tag === 'Delta' ? [event.message] : event.messages) ? Deferred.succeed(working, undefined) : Effect.void,
                ),
              ),
            { startImmediately: true },
          )
          yield* Deferred.await(working)
          yield* Fiber.interrupt(watch)
          const running = yield* kernel.invoke(harnessProcesses, {})
          assert.deepStrictEqual(
            running.map(entry => ({ agent: entry.agent, thread: entry.thread, runId: entry.runId })),
            [{ agent: 'claude-code', thread: threadId, runId: started.runId }],
            'the host dashboard can name the thread of the CLI this turn started',
          )
          assert.isTrue(running.every(entry => entry.pid > 0))
          yield* kernel.invoke(agentInterrupt, { runId: started.runId })
          const cancelled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'cancelled'),
            Stream.take(1),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(cancelled._tag === 'Some', 'the interrupted run reached cancelled')
          assert.deepStrictEqual(yield* kernel.invoke(harnessProcesses, {}), [], 'an ended CLI leaves the list')
        }),
      ),
    spawns(1) + 5_000,
  )

  live(
    'concurrent requests cannot consume the same prompt twice: a call that arrives before the journal holds the row joins the claim',
    () => {
      const entered = Deferred.makeUnsafe<string>()
      const release = Deferred.makeUnsafe<void>()
      return withSession(
        'claude',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('only once')
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', runId: 'run-external-claim' })
            assert.deepStrictEqual(first, { runId: 'run-external-claim', started: true, state: 'queued' })
            // The turn is claimed and its runs.start is held: no row exists for the journal to find.
            assert.strictEqual(yield* Deferred.await(entered), 'run-external-claim')
            // Reading the journal alone would claim a second turn here and spend the prompt on a second CLI.
            const joined = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
            assert.deepStrictEqual(joined, { runId: 'run-external-claim', started: false, state: 'queued' })
            yield* Deferred.succeed(release, undefined)
            const completed = yield* kernel.stream(runsWatch, { runId: first.runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
              Stream.runHead,
              Effect.timeout('10 seconds'),
            )
            assert.isTrue(completed._tag === 'Some', 'the claimed run started once released')
            const runs = yield* kernel.invoke(runsList, { threadId, kind: claudeTurnKind, limit: 10 })
            assert.deepStrictEqual(
              runs.map(run => run.runId),
              ['run-external-claim'],
            )
            assert.strictEqual(promptsIn(textOf(yield* messagesOf(threadId))), 1, 'exactly one CLI read the prompt')
          }),
        { plugins: [heldFirstStart({ kind: claudeTurnKind, entered, release })] },
      )
    },
    spawns(1),
  )

  live(
    'a start refused before the journal holds it leaves no claim: an explicit retry claims a new turn and runs it',
    () =>
      withSession(
        'claude',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('retry me')
            const refused = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'claude-code', runId: 'run-refused', wait: true }))
            assert.strictEqual(refused._tag, 'AgentLoopFailure')
            assert.include(refused.hint, 'runs.get')
            const retried = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
            assert.isTrue(retried.started, 'the retry starts a new turn instead of joining the refused claim')
            assert.notStrictEqual(retried.runId, 'run-refused')
            assert.strictEqual(retried.state, 'completed')
            assert.strictEqual(promptsIn(textOf(yield* messagesOf(threadId))), 1)
          }),
        { plugins: [refusedFirstStart(claudeTurnKind)] },
      ),
    spawns(1),
  )
})
