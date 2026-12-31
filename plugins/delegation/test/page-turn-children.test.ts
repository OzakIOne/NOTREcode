import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { RunStates, runKind, runsList, runsStart, runsWatch } from '@notrecode/runs'
import { local } from '@notrecode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Ref, Schema, Stream } from 'effect'
import { delegationPageTurnChildren, delegationTurnChildren } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

const turnKind = 'agent.external.fixture'

/** A CLI's turn kind, and the order in which the runs and the messages are read. */
const fixture = (reads: Ref.Ref<ReadonlyArray<'run' | 'messages'>>) =>
  definePlugin({
    id: 'fixture-page-reads',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: turnKind,
        description: 'A fixture external CLI turn.',
        input: Schema.Struct({}),
        output: Schema.Struct({}),
        startOperation: agentRun.id,
        run: () => Effect.succeed({}),
      }),
      contribute(runsList).around({
        name: 'record-runs-list',
        wrap: next => input =>
          Effect.andThen(
            Ref.update(reads, all => [...all, 'run' as const]),
            next(input),
          ),
      }),
      contribute(messagesList).around({
        name: 'record-messages-list',
        // A read of one message only asks whether the thread started a subagent; the pages are what this counts.
        wrap: next => input => Effect.andThen(input.limit === 1 ? Effect.void : Ref.update(reads, all => [...all, 'messages' as const]), next(input)),
      }),
    ]),
  })

const turnsOnThread = 6
const messagesPerTurn = 30

describe("a page of turns' subagents on a long thread", () => {
  // 2026-12-23: every turn of the page walked the thread back from its newest message, 1,404 reads for 50 turns.
  it.live(
    'reads the messages once for the whole page, after every run, and lists what each turn lists on its own',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-delegation-page-' })
        const reads = yield* Ref.make<ReadonlyArray<'run' | 'messages'>>([])
        const runtime = local({
          project: null,
          pluginLoad: 'off',
          builtins: distribution => distribution.filter(entry => ['threads', 'runs', 'usage', 'catch-up', 'triggers'].includes(entry.id)),
          plugins: [delegationPlugin(), fixture(reads)],
        })
        const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'long' })
          const post = (runId: string, step: number, parts: ReadonlyArray<Schema.Json>) =>
            kernel.invokeEncoded(messagesSend.id, {
              thread: thread.id,
              parts: [{ _tag: 'Extension', kind: 'agent.step', data: { runId, step } }, ...parts],
            })
          const settledRun = Effect.gen(function* () {
            const { runId } = yield* kernel.invoke(runsStart, { kind: turnKind, threadId: thread.id, input: {} })
            yield* kernel.stream(runsWatch, { runId }).pipe(
              Stream.filter(event => event.event._tag === 'Lifecycle' && RunStates.isTerminal(event.event.state)),
              Stream.runHead,
            )

            return runId
          })
          const turn = (index: number) =>
            Effect.gen(function* () {
              const runId = yield* settledRun
              const callId = `call-${index}`
              yield* post(runId, 0, [
                { _tag: 'ToolCall', callId, tool: 'Agent', input: { description: `Part ${index}` } },
                {
                  _tag: 'Extension',
                  kind: 'agent.subagent',
                  data: { parent: callId, activity: { _tag: 'Started', background: false, name: `Part ${index}`, task: null, model: 'haiku' } },
                },
              ])
              yield* Effect.forEach(Array.from({ length: messagesPerTurn }), (_, step) => post(runId, step + 1, [{ _tag: 'Text', text: `step ${step}` }]), {
                discard: true,
              })
              // The third turn's subagent never answers, so the page holds a failed row beside finished ones.
              if (index !== 2) yield* post(runId, messagesPerTurn + 1, [{ _tag: 'ToolResult', callId, output: { text: `answer ${index}` }, isError: false }])

              return runId
            })
          const runIds = yield* Effect.forEach(Array.from({ length: turnsOnThread }), (_, index) => turn(index))
          const readsOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            Effect.gen(function* () {
              yield* Ref.set(reads, [])
              const answer = yield* effect

              return { answer, reads: yield* Ref.get(reads) }
            })
          // The page goes first: a later read starts from the steps this one kept.
          const page = yield* readsOf(kernel.invoke(delegationPageTurnChildren, { threadId: thread.id, runIds }))
          const each = yield* Effect.forEach(runIds, runId => readsOf(kernel.invoke(delegationTurnChildren, { threadId: thread.id, runId })))

          assert.deepStrictEqual(
            page.answer.map(child => [child.turnRunId, child.name, child.state]),
            runIds.map((runId, index) => [runId, `Part ${index}`, index === 2 ? 'failed' : 'finished']),
          )
          assert.deepStrictEqual(
            page.answer,
            each.flatMap(turn => turn.answer),
            'the page lists exactly the rows each turn lists on its own',
          )
          const messageReads = (all: ReadonlyArray<string>) => all.filter(read => read === 'messages').length
          assert.isAbove(messageReads(page.reads), 1, 'the oldest turn is more than one page back')
          assert.isBelow(messageReads(page.reads), turnsOnThread, 'the page walks the thread once, not once for each turn')
          assert.strictEqual(messageReads(each[0]?.reads ?? []), 1, 'the oldest turn then reads only what came after the kept steps')
          // A run read after the messages could settle in between, and its subagent would read as one that never answered.
          assert.isBelow(page.reads.lastIndexOf('run'), page.reads.indexOf('messages'), 'every run is read before the messages')

          assert.strictEqual(page.reads.filter(read => read === 'run').length, 1, 'one list holds every turn of the page')

          assert.deepStrictEqual(yield* kernel.invoke(delegationPageTurnChildren, { threadId: thread.id, runIds: [] }), [])
          const withGone = yield* kernel.invoke(delegationPageTurnChildren, { threadId: thread.id, runIds: ['no-such-run', ...runIds] })
          assert.deepStrictEqual(withGone, page.answer, 'a run the journal no longer holds adds no row and hides none')

          // 2026-12-26: a coordinator whose last CLI subagent was 73,000 messages back read its newest turns' messages on every look.
          const plain = (count: number) =>
            Effect.forEach(Array.from({ length: count }), () =>
              Effect.gen(function* () {
                const runId = yield* settledRun
                yield* post(runId, 0, [{ _tag: 'Text', text: 'no subagent here' }])

                return runId
              }),
            )
          const later = yield* plain(3)
          const newest = yield* readsOf(kernel.invoke(delegationPageTurnChildren, { threadId: thread.id, runIds: later }))
          assert.deepStrictEqual(newest, { answer: [], reads: ['run'] }, 'turns after the last CLI subagent read no messages')
          const again = yield* turn(turnsOnThread)
          const started = yield* kernel.invoke(delegationPageTurnChildren, { threadId: thread.id, runIds: [...later, again] })
          assert.deepStrictEqual(
            started.map(child => [child.turnRunId, child.name]),
            [[again, `Part ${turnsOnThread}`]],
            'a CLI subagent started since is found',
          )
        }).pipe(Effect.provideService(CurrentInvocation, human('alice', { correlationId: 'test' })), Effect.provide(runtime.pipe(Layer.provide(environment))))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime and posts about 190 messages.
    15_000,
  )
})
