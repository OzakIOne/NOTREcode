import { assert, describe } from '@effect/vitest'
import { agentInterrupt, agentRun, agentsList } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { usageReport } from '@maocode/observability'
import { runsWatch } from '@maocode/runs'
import { messagesSend, messagesWatch, type Message } from '@maocode/threads/contracts'
import { approvalsPlugin } from '@maocode/tools-core'
import { Deferred, Effect, Fiber, FileSystem, Stream } from 'effect'
import { accountIn, detailOf, findPart, live, messagesOf, partsOf, sessionMarkers, spawns, textOf, threadWith, withSession } from './harness.ts'

describe.concurrent('copilot -p --output-format json', () => {
  live(
    'runs in the thread workspace in the leased profile, posts text, reasoning and tool messages, records usage and the session',
    () =>
      withSession(
        'copilot',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
            assert.isTrue(started.started)
            assert.strictEqual(started.state, 'completed')
            assert.strictEqual((yield* detailOf(started.runId)).kind, 'agent.external.copilot')

            const messages = yield* messagesOf(threadId)
            const text = textOf(messages)
            assert.include(text, 'prompt:read the readme resume:none')
            // The CLI ran in the thread's workspace root: the real path, as a child's `process.cwd()` reports it.
            assert.include(text, `cwd:${yield* fs.realPath(dirs.workspace)}`)
            // The same directory in PWD: a CLI that reads it instead of its own cwd must not start in the server's.
            assert.include(text, `pwd:${dirs.workspace}`)
            // The account's `COPILOT_HOME`, not the server's own login.
            assert.include(text, `profile:${dirs.home}/copilot-alex`)
            // The default approval mode asks, so Copilot never gets its blanket tool approval.
            assert.include(text, 'allowAll:false')
            assert.include(text, 'done')

            const reasoning = partsOf(messages).find(part => part._tag === 'Extension' && part.kind === 'agent.reasoning')
            assert.deepInclude(reasoning, { _tag: 'Extension', kind: 'agent.reasoning', data: { text: 'weighing the request' } })
            assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'call-1', tool: 'shell', input: { command: 'ls' } })
            assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
              _tag: 'ToolResult',
              callId: 'call-1',
              output: { content: 'README.md', error: null },
              isError: false,
            })
            assert.deepStrictEqual(sessionMarkers(messages), ['sess-1'])

            const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
            assert.deepInclude(
              usage.groups.find(entry => entry.key === 'gpt-5'),
              {
                calls: 1,
                inputTokens: 120,
                cachedTokens: 20,
                outputTokens: 30,
                costMicros: 0,
              },
            )

            assert.include(
              (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
              'copilot',
            )
            const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true }))
            assert.strictEqual(empty._tag, 'NothingToRun')
          }),
        {
          account: dirs => [
            accountIn({ runtime: 'copilot', account: 'copilot-alex', profileDir: `${dirs.home}/copilot-alex`, environment: dir => ({ COPILOT_HOME: dir }) }),
          ],
        },
      ),
    spawns(1),
  )

  live(
    'resumes the CLI session on the next turn and sends only the new messages',
    () =>
      withSession('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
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
    'allows every tool (--allow-all-tools) only when the thread approval mode is full-access',
    () =>
      withSession(
        'copilot',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('needs-a-tool please')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'allowAll:true')
          }),
        { plugins: [approvalsPlugin({ defaultMode: 'full-access' })] },
      ),
    spawns(2),
  )

  live(
    'refuses a turn that needs a tool while the mode asks, and the reason names the native agent, not a wider mode',
    () =>
      withSession('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('needs-a-tool please')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          assert.strictEqual(started.state, 'failed')
          const reason = (yield* detailOf(started.runId)).reason ?? ''
          assert.include(reason, 'permission: Permission denied')
          // A CLI turn cannot park a guarded action, so the hint routes it to the native agent's approval card and never
          // suggests widening the mode (1c4c75f52).
          assert.include(reason, 'A CLI turn cannot ask a person, so a guarded write is refused instead of parked')
          assert.include(reason, 'Run that action with the native agent on the same thread')
          assert.notInclude(reason, 'approvals.setMode')
        }),
      ),
    spawns(1),
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withSession('copilot-hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot' })
          assert.isTrue(started.started)
          const working = yield* Deferred.make<void>()
          // The watch subscribes after the run starts, so a message the CLI already wrote arrives in its snapshot, not
          // as a delta: both say the CLI is awake.
          const saysWorking = (messages: ReadonlyArray<Message>) =>
            messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text.includes('working')))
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
          yield* kernel.invoke(agentInterrupt, { runId: started.runId })
          const cancelled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'cancelled'),
            Stream.take(1),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(cancelled._tag === 'Some', 'the interrupted run reached cancelled')
        }),
      ),
    spawns(1) + 5_000,
  )

  live(
    'a quota refusal fails the run with the CLI message, which is what the account fallback reads',
    () =>
      withSession('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('usage-limit please')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          assert.strictEqual(started.state, 'failed')
          assert.include((yield* detailOf(started.runId)).reason ?? '', 'quota: You have exceeded your quota.')
        }),
      ),
    spawns(1),
  )
})
