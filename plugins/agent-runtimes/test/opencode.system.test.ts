import { assert, describe } from '@effect/vitest'
import { agentEvents, agentInterrupt, agentRun, agentsList, isAgentProgress } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { runsWatch } from '@notrecode/runs'
import { messagesSend, messagesWatch, type Message } from '@notrecode/threads/contracts'
import { approvalsPlugin } from '@notrecode/tools-core'
import { Deferred, Effect, Fiber, FileSystem, Stream } from 'effect'
import { McpGateway, McpGatewayServers } from '../src/index.ts'
import {
  accountIn,
  detailOf,
  findPart,
  live,
  messagesOf,
  partsOf,
  scratch,
  session,
  sessionMarkers,
  spawns,
  textOf,
  threadWith,
  withSession,
} from './harness.ts'

describe.concurrent('opencode run --format json', () => {
  live(
    'runs in the thread workspace (PWD included), posts text, reasoning and tool messages, records usage and the session',
    () =>
      withSession('opencode', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          assert.isTrue(started.started)
          assert.strictEqual(started.state, 'completed')
          assert.strictEqual((yield* detailOf(started.runId)).kind, 'agent.external.opencode')

          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          // opencode starts in `process.env.PWD` when it is set, not in the process cwd: the runtime must point it here.
          assert.include(text, `prompt:read the readme session:none dir:${dirs.workspace}`)
          // A thread that asks for approval never lets the CLI auto-approve its own tool asks.
          assert.include(text, 'auto:false')
          assert.include(text, 'done')
          const reasoning = partsOf(messages).find(part => part._tag === 'Extension' && part.kind === 'agent.reasoning')
          assert.deepInclude(reasoning, { _tag: 'Extension', kind: 'agent.reasoning', data: { text: 'weighing the request' } })
          assert.deepStrictEqual(findPart(messages, 'ToolCall'), { _tag: 'ToolCall', callId: 'call-1', tool: 'bash', input: { command: 'ls' } })
          assert.deepStrictEqual(findPart(messages, 'ToolResult'), {
            _tag: 'ToolResult',
            callId: 'call-1',
            output: { output: 'README.md', error: null },
            isError: false,
          })
          assert.deepStrictEqual(sessionMarkers(messages), ['ses-1'])

          const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
          assert.deepInclude(
            usage.groups.find(entry => entry.key === 'opencode'),
            {
              calls: 1,
              inputTokens: 150,
              cachedTokens: 20,
              outputTokens: 35,
              costMicros: 12_300,
            },
          )

          assert.include(
            (yield* kernel.invoke(agentsList, {})).map(agent => agent.id),
            'opencode',
          )
          const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true }))
          assert.strictEqual(empty._tag, 'NothingToRun')
        }),
      ),
    spawns(1),
  )

  live(
    "loads the person's global instructions by default: OpenCode keeps its own config directory",
    () =>
      withSession('opencode', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          assert.include(textOf(yield* messagesOf(threadId)), 'config:global claude-prompt:on')
        }),
      ),
    spawns(1),
  )

  live(
    "hands OpenCode notrecode's MCP gateway as a local server in its inline config, scoped to the turn's thread and run",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const gateway = McpGatewayServers.for({ home: dirs.home, host: { execPath: '/opt/notre', script: undefined } })
        const seen = yield* session(
          { ...dirs, mode: 'opencode' },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const run = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })

            assert.strictEqual(run.state, 'completed')
            return { threadId, runId: run.runId, text: textOf(yield* messagesOf(threadId)) }
          }),
        ).pipe(Effect.provideService(McpGateway, gateway))
        const inline = /mcp:(\{.*\})/u.exec(seen.text)?.[1]
        assert.isDefined(inline, `OpenCode got no OPENCODE_CONFIG_CONTENT: ${seen.text}`)
        assert.deepStrictEqual(JSON.parse(inline ?? 'null'), {
          mcp: {
            servers: {
              notrecode: {
                type: 'local',
                command: ['/opt/notre', ...gateway.args],
                environment: { NOTRECODE_HOME: dirs.home, NOTRE_THREAD_ID: seen.threadId, NOTRE_AGENT_ID: 'agent:opencode', NOTRE_RUN_ID: seen.runId },
                timeout: { startup: 60_000 },
              },
            },
          },
        })
      }),
    spawns(1),
  )

  live(
    'globalInstructions: false runs OpenCode without its global AGENTS.md or ~/.claude/CLAUDE.md, in a directory the turn removes',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { ...dirs, mode: 'opencode', runtimeOptions: { globalInstructions: false } },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const threadId = yield* threadWith('read the readme')
            const run = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
            assert.strictEqual(run.state, 'completed')
            const text = textOf(yield* messagesOf(threadId))
            const config = /config:(\S+) claude-prompt:(\S+)/.exec(text)
            assert.isNotNull(config, text)
            if (config === null) return
            assert.notStrictEqual(config[1], 'global')
            assert.strictEqual(config[2], '1')
            assert.isFalse(yield* fs.exists(config[1] ?? ''), 'the scratch config directory outlives its turn')
          }),
        )
      }),
    spawns(1),
  )

  live(
    "streams the CLI's answer as text deltas, so `notre chat` prints it and not only the tool lines",
    () =>
      withSession('opencode', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('read the readme')
          const answer = yield* Effect.forkChild(
            kernel.stream(agentEvents, { threadId }).pipe(
              Stream.filter(isAgentProgress),
              Stream.map(delivery => delivery.event),
              Stream.filter(event => event._tag === 'TextDelta' && event.delta.includes('done')),
              Stream.runHead,
              Effect.timeoutOption('5 seconds'),
            ),
            { startImmediately: true },
          )
          const run = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          assert.strictEqual(run.state, 'completed')
          const delta = yield* Fiber.join(answer)
          assert.isTrue(delta._tag === 'Some' && delta.value._tag === 'Some', 'the final text reached agent.events as a TextDelta')
          if (delta._tag !== 'Some' || delta.value._tag !== 'Some') return
          const posted = (yield* messagesOf(threadId)).find(message => message.parts.some(part => part._tag === 'Text' && part.text.includes('done')))
          const stamp = posted?.parts.find(part => part._tag === 'Extension' && part.kind === 'agent.step')
          // The web keeps a streamed preview until the message stamped with the same step arrives (`timeline.ts` livePosted).
          assert.deepInclude(stamp?._tag === 'Extension' ? stamp.data : undefined, { runId: run.runId, step: delta.value.value.step })
        }),
      ),
    spawns(1),
  )

  live(
    'resumes the CLI session on the next turn and sends only the new messages',
    () =>
      withSession('opencode', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
          const messages = yield* messagesOf(threadId)
          const text = textOf(messages)
          assert.include(text, 'prompt:first session:none')
          assert.include(text, 'prompt:second session:ses-1')
          assert.deepStrictEqual(sessionMarkers(messages), ['ses-1'], 'the session marker is written once, not per turn')
        }),
      ),
    spawns(2),
  )

  live(
    'passes --auto when the thread approval mode is full-access',
    () =>
      withSession(
        'opencode',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'auto:true')
          }),
        { plugins: [approvalsPlugin({ defaultMode: 'full-access' })] },
      ),
    spawns(2),
  )

  live(
    'runs the turn in the account profile it was leased, so two accounts never share an OpenCode session',
    () =>
      withSession(
        'opencode',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
            assert.strictEqual(started.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), `profile:${dirs.home}/opencode-go-mine/config`)
            assert.deepInclude((yield* detailOf(started.runId)).output, { account: 'opencode-go-mine' })
          }),
        {
          account: dirs => [
            accountIn({
              runtime: 'opencode',
              account: 'opencode-go-mine',
              profileDir: `${dirs.home}/opencode-go-mine`,
              environment: dir => ({
                XDG_CONFIG_HOME: `${dir}/config`,
                XDG_DATA_HOME: `${dir}/data`,
                XDG_CACHE_HOME: `${dir}/cache`,
                XDG_STATE_HOME: `${dir}/state`,
              }),
            }),
          ],
        },
      ),
    spawns(1),
  )

  live(
    'agent.interrupt kills the CLI process group and the run ends cancelled',
    () =>
      withSession('opencode-hang', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('work forever')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode' })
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
    'an error line fails the run with the CLI message, which is what the account fallback reads',
    () =>
      withSession('opencode', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('usage-limit please')
          const started = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode' })
          const failed = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
            Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'failed'),
            Stream.take(1),
            Stream.runHead,
            Effect.timeout('5 seconds'),
          )
          assert.isTrue(failed._tag === 'Some', 'the run failed instead of completing on the error line')
          assert.include((yield* detailOf(started.runId)).reason ?? '', 'OpenCode Go usage limit reached')
        }),
      ),
    spawns(1),
  )
})
