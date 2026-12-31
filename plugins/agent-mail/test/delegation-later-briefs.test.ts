import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, AgentLoopSettings, agentRun, ThreadSettings } from '@notrecode/agent-loop'
import { agentSteer, turnRunKind } from '@notrecode/agent-loop/contracts'
import { agentQueueAdd } from '@notrecode/agent-loop/queue'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent } from '@notrecode/kernel-test/invocation'
import { modelsPlugin, scriptedModels, type ScriptedTurn } from '@notrecode/models'
import { type ModelRequest, modelsInvoke } from '@notrecode/models/contracts'
import { runKind } from '@notrecode/runs'
import { runsGet, runsList, runsStart, RunStates, runsWatch } from '@notrecode/runs/contracts'
import { builtin, local } from '@notrecode/runtime'
import { type Message, messagesList, messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { triggersPlugin, triggersRun, wakeMe } from '@notrecode/triggers'
import { triggersDisable, triggersList } from '@notrecode/triggers/contracts'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Option, Path, Ref, Schema, type Scope, Stream, SubscriptionRef } from 'effect'
import { agentMailPlugin, agentsSend } from '../src/index.ts'
import { agentChildren, delegationReport } from '@notrecode/delegation/contracts'
import { delegationPlugin } from '@notrecode/delegation'

/** This file hands these to the runtime itself, with settings of its own. */
const ownPlugins = new Set(['agent-mail', 'delegation', 'triggers'])

/**
 * A coordinator is told when a turn it started in its finished child ends, as it was for the first brief. Every case
 * delegates apples, reads that report, and then sends the child more. A case that expects no report sends one more brief
 * at its end and waits for that one's: what was not reported by then never was.
 */

const lastUser = (request: ModelRequest) => {
  const message = request.messages.findLast(entry => entry.role === 'user')
  return message?.role === 'user' ? (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)) : ''
}

/** The worker counts the last fruit it was asked for, mails it when told to, or ends on a failed tool call without words. */
const worker = (request: ModelRequest): ScriptedTurn => {
  const asked = lastUser(request)
  const fruit = [...asked.matchAll(/ount the (\w+)/gu)].at(-1)?.[1] ?? 'nothing'
  const mailTo = /mail it to (thread:[\w-]+)/u.exec(asked)?.[1]
  if (request.messages.at(-1)?.role === 'tool') {
    const calls = request.messages.slice(request.messages.findLastIndex(message => message.role === 'user')).filter(message => message.role === 'tool')
    if (asked.includes('then look around') && calls.length === 1) return { toolCalls: [{ name: 'agents_list', params: {} }] }
    return fruit === 'stones' ? { text: [] } : { text: ['Sent it.'] }
  }
  if (fruit === 'stones') return { toolCalls: [{ name: 'agents_send', params: { to: 'thread:none-of-that-name', body: 'lost' } }] }
  if (mailTo !== undefined) return { toolCalls: [{ name: 'agents_send', params: { to: mailTo, body: `${fruit}: 3` } }] }
  return { text: [`${fruit}: 3`] }
}

const coordinator = (request: ModelRequest): ScriptedTurn => {
  if (request.messages.at(-1)?.role === 'tool') return { text: ['Delegated; ending my turn.'] }
  const asked = lastUser(request)
  if (asked.startsWith('Look after the fruit')) {
    const limit = asked.includes('within an hour') ? { timeLimitMinutes: 60 } : {}
    return { toolCalls: [{ name: 'agent_delegate', params: { tasks: [{ task: 'Count the apples', agent: 'worker', title: 'fruit', ...limit }] } }] }
  }
  return { text: ['Read it.'] }
}

const router = (request: ModelRequest) => (request.system?.includes('WORKER') === true ? worker(request) : coordinator(request))

/** Holds the worker's model call about one fruit until it is released, and says when it was reached. */
interface Hold {
  readonly fruit: string
  readonly reached: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
}

const makeHold = (fruit: string) =>
  Effect.gen(function* () {
    return { fruit, reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() } satisfies Hold
  })

const holdPlugin = (hold: Hold) =>
  definePlugin({
    id: `fixture-hold-${hold.fruit}`,
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(modelsInvoke).around({
        name: 'hold',
        wrap: next => input =>
          input.system?.includes('WORKER') === true && lastUser(input).includes(hold.fruit)
            ? Stream.unwrap(Deferred.succeed(hold.reached, undefined).pipe(Effect.andThen(Deferred.await(hold.release)), Effect.as(next(input))))
            : next(input),
      }),
    ]),
  })

/**
 * A turn of a CLI in the child, as `agent-runtimes` runs one: a message steered into it is posted there and then with an
 * `agent.steered` part, and one its CLI had not read when the turn ended goes back to the queue under its own id. The turn
 * after it is the worker's: a message steered into a CLI turn that is over starts it.
 */
interface CliTurn {
  readonly runId: string
  readonly reads: boolean
  readonly reached: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
  readonly handed: Ref.Ref<ReadonlyArray<string>>
}

const cliKind = 'agent.external.worker'

const makeCliTurn = (reads = false) =>
  Effect.gen(function* () {
    return {
      runId: 'cli-turn',
      reads,
      reached: yield* Deferred.make<void>(),
      release: yield* Deferred.make<void>(),
      handed: yield* Ref.make<ReadonlyArray<string>>([]),
    } satisfies CliTurn
  })

const cliPlugin = (cli: CliTurn) =>
  definePlugin({
    id: 'fixture-cli-turn',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: cliKind,
        description: 'A turn of a CLI.',
        input: Schema.Struct({ threadId: Schema.String, agent: Schema.String }),
        output: Schema.Struct({}),
        startOperation: agentRun.id,
        run: ({ threadId }) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(cli.reached, undefined)
            yield* Deferred.await(cli.release)
            if (cli.reads) return {}
            const kernel = yield* Kernel
            const handed = yield* Ref.get(cli.handed)
            const { messages } = yield* kernel.invoke(messagesList, { thread: threadId, limit: 500 }).pipe(Effect.orDie)
            yield* Effect.forEach(
              messages.filter(message => handed.includes(message.id)),
              ({ id, author: { installation, ...author }, parts }) =>
                kernel
                  .invoke(agentQueueAdd, { threadId, text: parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n'), clientId: id })
                  .pipe(
                    withInvocation({
                      participant: installation === null ? author : { ...author, installation },
                      scope: { thread: threadId },
                      correlationId: cli.runId,
                    }),
                    Effect.orDie,
                  ),
              { discard: true },
            )

            return {}
          }),
      }),
      contribute(agentSteer).around({
        name: 'cli',
        wrap: next => input =>
          Effect.gen(function* () {
            if (input.runId !== cli.runId) return yield* next(input)
            const kernel = yield* Kernel
            const turn = yield* kernel.invoke(runsGet, { runId: cli.runId }).pipe(Effect.orDie)
            const thread = turn.threadId ?? ''
            const over = RunStates.isTerminal(turn.state)
            const message = yield* kernel
              .invoke(messagesSend, {
                thread,
                ...(input.once === undefined ? {} : { once: input.once }),
                parts: [
                  { _tag: 'Text', text: input.text ?? '' },
                  ...(over ? [] : [{ _tag: 'Extension' as const, kind: 'agent.steered', data: { runId: cli.runId } }]),
                ],
              })
              .pipe(Effect.orDie)
            const posted = { messageId: message.id, messageSeq: message.seq, mode: 'next-step' as const }
            if (over) {
              const started = yield* kernel.invoke(agentRun, { threadId: thread, agent: 'worker' }).pipe(Effect.orDie)
              return { ...posted, runId: started.runId, delivered: 'new-run' as const }
            }
            yield* Ref.update(cli.handed, ids => [...ids, message.id])

            return { ...posted, runId: cli.runId, delivered: 'next-step' as const }
          }),
      }),
    ]),
  })

type Settled = SubscriptionRef.SubscriptionRef<ReadonlyArray<string>>

/** The runs whose report is through, wake included. */
const reportsPlugin = (settled: Settled) =>
  definePlugin({
    id: 'fixture-reports',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(delegationReport).around({
        name: 'settled',
        wrap: next => input => Effect.tap(next(input), output => SubscriptionRef.update(settled, runs => [...runs, ...output.reported])),
      }),
    ]),
  })

const NoConfig = Schema.Struct({})

const session = <A, E>(
  options: { readonly home: string; readonly settled: Settled; readonly holds?: ReadonlyArray<Hold>; readonly cli?: CliTurn; readonly stalledMinutes?: number },
  use: Effect.Effect<A, E, Kernel | Scope.Scope>,
) => {
  const extra = [
    builtin({
      id: 'models',
      description: 'Scripted models.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: Array.from({ length: 60 }, () => router) })],
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      // The child keeps the agent it was started with (`agent-loop.agent`): the turn a mail starts runs that one.
      config: AgentLoopSettings,
      threadSettings: ThreadSettings.fields,
      threadOnlySettings: ThreadSettings.threadOnlyFields,
      plugins: () => [
        agentLoopPlugin({
          defaultModel: 'scripted/default',
          agents: [
            {
              id: 'coordinator',
              model: 'scripted/default',
              systemPrompt: 'COORDINATOR: delegate, then read the results.',
              tools: ['agent.delegate', 'agents.send'],
            },
            { id: 'worker', model: 'scripted/default', systemPrompt: 'WORKER: do the task and answer briefly.', tools: ['agents.send', 'agents.list'] },
          ],
        }),
      ],
    }),
  ]
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: distribution => withConfigBuiltin([...distribution.filter(entry => !ownPlugins.has(entry.id)), ...extra]),
    plugins: [
      triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }),
      delegationPlugin(options.stalledMinutes === undefined ? {} : { stalledMinutes: options.stalledMinutes }),
      agentMailPlugin({}),
      reportsPlugin(options.settled),
      ...(options.holds ?? []).map(holdPlugin),
      ...(options.cli === undefined ? [] : [cliPlugin(options.cli)]),
    ],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return Effect.gen(function* () {
    // The local profile supervises triggers while someone streams triggers.run.
    yield* Effect.forkScoped(Stream.runDrain((yield* Kernel).stream(triggersRun, {})))
    return yield* use
  }).pipe(Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

const textPart = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

interface Family {
  readonly parent: string
  readonly child: string
  readonly firstRun: string
  readonly settled: Settled
}

/** The report of this run is through. The bound is no signal: it ends a red run whose report never comes. */
const reported = (settled: Settled, runId: string) =>
  SubscriptionRef.changes(settled).pipe(
    Stream.filter(runs => runs.includes(runId)),
    Stream.runHead,
    Effect.timeoutOption('10 seconds'),
    Effect.map(found => assert.isTrue(Option.isSome(found), `the coordinator was never told that run ${runId} ended`)),
  )

const ended = (runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* RunStates.untilResting(kernel.stream(runsWatch, { runId }))
    return yield* kernel.invoke(runsGet, { runId })
  })

/** Acts as the coordinator's agent, in its thread. */
const asCoordinator = (family: Family) => withInvocation(agent('agent:coordinator', { scope: { thread: family.parent }, correlationId: 'coordinator-turn' }))

/** Acts as a coordinator that is a CLI agent: its calls arrive through the MCP server, on behalf of its person. */
const asClaudeCode = (family: Family) =>
  withInvocation({
    participant: { id: 'mcp:claude-code', kind: 'mcp', onBehalfOf: { id: 'owner', kind: 'human' } },
    scope: { thread: family.parent },
    correlationId: 'claude-code-call',
  })

const turnsOf = (threadId: string) =>
  Effect.flatMap(Kernel, kernel => Effect.map(kernel.invoke(runsList, { threadId, kind: turnRunKind }), runs => runs.map(run => run.runId)))

const delegated = (settled: Settled, task = 'Look after the fruit') =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const parent = yield* kernel.invoke(threadsCreate, { title: 'fruit' })
    yield* kernel.invoke(messagesSend, { thread: parent.id, parts: [{ _tag: 'Text', text: task }] })
    yield* kernel.invoke(agentRun, { threadId: parent.id, agent: 'coordinator', wait: true })
    const [child] = yield* kernel.invoke(agentChildren, { threadId: parent.id })
    assert.isDefined(child)
    yield* reported(settled, child.runId)

    return { parent: parent.id, child: child.threadId, firstRun: child.runId, settled } satisfies Family
  })

/** Mails the child as its coordinator and answers the turn that started. */
const brief = (family: Family, body: string, signed = asCoordinator(family)) =>
  Effect.gen(function* () {
    const sent = yield* (yield* Kernel).invoke(agentsSend, { to: `thread:${family.child}`, body }).pipe(signed)
    assert.isNotNull(sent.runId, 'the brief started a turn')

    return sent.runId ?? ''
  })

/** The fruit each report in the coordinator's thread carries, in order. */
const fruitReported = (family: Family) =>
  Effect.gen(function* () {
    const { messages } = yield* (yield* Kernel).invoke(messagesList, { thread: family.parent, limit: 500 })

    return messages
      .filter(message => message.parts.some(part => part._tag === 'Extension' && part.kind === 'delegation.results'))
      .map(message => /(\w+): 3/u.exec(textPart(message))?.[1] ?? textPart(message))
  })

const inScratch = <A, E>(use: (settled: Settled, home: string) => Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-later-briefs-' })
    // A coordinator behind the MCP server changes the child's thread, which any narrower mode asks a person about.
    yield* fs.writeFileString((yield* Path.Path).join(home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
    return yield* use(yield* SubscriptionRef.make<ReadonlyArray<string>>([]), home)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

// Each boots the local runtime (SQLite) and runs up to eight scripted turns; a busy host doubles it.
const patience = 40_000

describe('a brief sent to a child that already reported', () => {
  it.live(
    'reports the end of each turn it starts once, whether mailed or steered',
    () =>
      inScratch((settled, home) =>
        session(
          { home, settled },
          Effect.gen(function* () {
            const family = yield* delegated(settled)
            const before = yield* turnsOf(family.parent)
            const pears = yield* brief(family, 'Count the pears')
            yield* reported(settled, pears)
            const steered = yield* (yield* Kernel).invoke(agentSteer, { runId: pears, text: 'Count the plums' }).pipe(asCoordinator(family))
            assert.strictEqual(steered.delivered, 'new-run')
            yield* reported(settled, steered.runId)
            assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears', 'plums'])
            assert.lengthOf(yield* turnsOf(family.parent), before.length + 2, 'each report woke the coordinator once')
            assert.lengthOf(yield* turnsOf(family.child), 3, 'no report started a turn in the child')
          }),
        ),
      ),
    patience,
  )

  it.live(
    'reports the same to a coordinator whose calls come through the MCP server',
    () =>
      inScratch((settled, home) =>
        session(
          { home, settled },
          Effect.gen(function* () {
            const family = yield* delegated(settled)
            const pears = yield* brief(family, 'Count the pears', asClaudeCode(family))
            yield* reported(settled, pears)
            const steered = yield* (yield* Kernel).invoke(agentSteer, { runId: pears, text: 'Count the plums' }).pipe(asClaudeCode(family))
            yield* reported(settled, steered.runId)
            assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears', 'plums'])
          }),
        ),
      ),
    patience,
  )

  it.live(
    'reports a busy child whose report trigger went off without firing',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const apples = yield* makeHold('apples')
          const figs = yield* makeHold('figs')
          yield* session(
            { home, settled, holds: [apples, figs], stalledMinutes: 0.005 },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const parent = yield* kernel.invoke(threadsCreate, { title: 'fruit' })
              yield* kernel.invoke(messagesSend, { thread: parent.id, parts: [{ _tag: 'Text', text: 'Look after the fruit' }] })
              yield* kernel.invoke(agentRun, { threadId: parent.id, agent: 'coordinator', wait: true })
              yield* Deferred.await(apples.reached)
              const [child] = yield* kernel.invoke(agentChildren, { threadId: parent.id })
              assert.isDefined(child)
              const armed = (yield* kernel.invoke(triggersList, {})).filter(trigger => trigger.name.startsWith('subagents of'))
              assert.lengthOf(armed, 1)
              yield* Effect.forEach(armed, trigger => kernel.invoke(triggersDisable, { id: trigger.id }))
              // A person's next message keeps the child busy from the moment its first turn ends.
              yield* kernel.invoke(agentQueueAdd, { threadId: child.threadId, text: 'Count the figs' })
              yield* Deferred.succeed(apples.release, undefined)
              yield* Deferred.await(figs.reached)
              const told = yield* kernel.stream(messagesWatch, { thread: parent.id }).pipe(
                Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
                Stream.filter(message => message.parts.some(part => part._tag === 'Extension' && part.kind === 'delegation.results')),
                Stream.runHead,
                Effect.timeoutOption('10 seconds'),
              )
              yield* Deferred.succeed(figs.release, undefined)
              assert.isTrue(Option.isSome(Option.flatten(told)), 'the coordinator heard of the child while it was busy with another turn')
            }),
          )
        }),
      ),
    patience,
  )

  it.live(
    'reports no mail sent without waking, and no turn a person started',
    () =>
      inScratch((settled, home) =>
        session(
          { home, settled },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const family = yield* delegated(settled)
            yield* kernel.invoke(agentsSend, { to: `thread:${family.child}`, body: 'Count the limes', wake: false }).pipe(asCoordinator(family))
            yield* kernel.invoke(messagesSend, { thread: family.child, parts: [{ _tag: 'Text', text: 'Count the figs' }] })
            const own = yield* kernel.invoke(agentRun, { threadId: family.child, agent: 'worker', wait: true })
            assert.strictEqual(own.state, 'completed')
            yield* reported(settled, yield* brief(family, 'Count the pears'))
            assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears'])
          }),
        ),
      ),
    patience,
  )

  it.live(
    'adds no report to the mail the child ended its turn with',
    () =>
      inScratch((settled, home) =>
        session(
          { home, settled },
          Effect.gen(function* () {
            const family = yield* delegated(settled)
            const before = yield* turnsOf(family.parent)
            yield* reported(settled, yield* brief(family, `Count the kiwis and mail it to thread:${family.parent}`))
            assert.deepStrictEqual(yield* fruitReported(family), ['apples'])
            assert.lengthOf(yield* turnsOf(family.parent), before.length + 1, 'the mail woke the coordinator, the report did not')
            yield* reported(settled, yield* brief(family, 'Count the pears'))
            assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears'])
          }),
        ),
      ),
    patience,
  )

  it.live(
    'does not hold the new turn to the time limit of the work it reported',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const hold = yield* makeHold('grapes')
          yield* session(
            { home, settled, holds: [hold] },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const family = yield* delegated(settled, 'Look after the fruit within an hour')
              const grapes = yield* brief(family, 'Count the grapes')
              yield* Deferred.await(hold.reached)
              const [child] = yield* kernel.invoke(agentChildren, { threadId: family.parent })
              assert.strictEqual(child?.runId, grapes)
              assert.isUndefined(child?.timeLimitAt)
              yield* Deferred.succeed(hold.release, undefined)
              yield* reported(settled, grapes)
            }),
          )
        }),
      ),
    patience,
  )

  it.live(
    'does not wake a coordinator that set its own wake on the turn, or waited for it',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const hold = yield* makeHold('grapes')
          yield* session(
            { home, settled, holds: [hold] },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const family = yield* delegated(settled)
              const before = yield* turnsOf(family.parent)
              const grapes = yield* brief(family, 'Count the grapes')
              yield* kernel.invoke(wakeMe, { on: 'run', target: grapes }).pipe(asCoordinator(family))
              // The wake's own turn: the first one of the coordinator that starts after the hold opens.
              yield* Deferred.succeed(hold.release, undefined)
              yield* reported(settled, grapes)
              yield* kernel.stream(messagesWatch, { thread: family.parent }).pipe(
                Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
                Stream.filter(message => message.author.kind === 'agent' && textPart(message) === 'Read it.'),
                Stream.take(2),
                Stream.runDrain,
              )
              assert.lengthOf(yield* turnsOf(family.parent), before.length + 1, 'its own wake, and no second one')

              yield* kernel.invoke(messagesSend, { thread: family.child, parts: [{ _tag: 'Text', text: 'Count the dates' }] })
              yield* kernel.invoke(agentRun, { threadId: family.child, agent: 'worker', wait: true }).pipe(asCoordinator(family))
              yield* reported(settled, yield* brief(family, 'Count the pears'))
              assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'grapes', 'pears'])
            }),
          )
        }),
      ),
    patience,
  )

  it.live(
    'starts nothing in the child when its turn broke off',
    () =>
      inScratch((settled, home) =>
        session(
          { home, settled },
          Effect.gen(function* () {
            const family = yield* delegated(settled)
            const stones = yield* brief(family, 'Count the stones')
            yield* reported(settled, stones)
            assert.deepStrictEqual(new Set(yield* turnsOf(family.child)), new Set([family.firstRun, stones]))
            assert.lengthOf(yield* fruitReported(family), 2)
          }),
        ),
      ),
    patience,
  )

  it.live(
    'reports the turn a queued brief starts, once the turn of somebody else is over',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const hold = yield* makeHold('figs')
          yield* session(
            { home, settled, holds: [hold] },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const family = yield* delegated(settled)
              yield* kernel.invoke(messagesSend, { thread: family.child, parts: [{ _tag: 'Text', text: 'Count the figs' }] })
              const own = yield* kernel.invoke(agentRun, { threadId: family.child, agent: 'worker' })
              yield* Deferred.await(hold.reached)
              yield* kernel.invoke(agentQueueAdd, { threadId: family.child, text: 'Count the pears' }).pipe(asCoordinator(family))
              yield* Deferred.succeed(hold.release, undefined)
              assert.strictEqual((yield* ended(own.runId)).state, 'completed')
              yield* SubscriptionRef.changes(settled).pipe(
                Stream.filter(runs => runs.length === 2),
                Stream.runHead,
                Effect.timeoutOption('10 seconds'),
              )
              assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears'])
            }),
          )
        }),
      ),
    patience,
  )

  it.live(
    'still reports after a restart between the brief and the end of its turn',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const hold = yield* makeHold('pears')
          const { family, pears } = yield* session(
            { home, settled, holds: [hold] },
            Effect.gen(function* () {
              const started = yield* delegated(settled)
              const run = yield* brief(started, 'Count the pears')
              yield* Deferred.await(hold.reached)

              return { family: started, pears: run }
            }),
          )
          // The next server on the same home: nothing is held there.
          yield* session(
            { home, settled },
            Effect.gen(function* () {
              yield* reported(settled, pears)
              assert.isTrue(RunStates.isTerminal((yield* ended(pears)).state))
              assert.lengthOf(yield* fruitReported(family), 2, 'the first report, and one for the turn the restart cut')
            }),
          )
        }),
      ),
    patience,
  )

  /** A CLI turn that somebody else started runs in the child while `during` does. */
  const inCliTurn = <A, E, R>(family: Family, cli: CliTurn, during: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      yield* Effect.forkScoped(
        kernel.invoke(runsStart, {
          kind: cliKind,
          runId: cli.runId,
          threadId: family.child,
          input: { threadId: family.child, agent: 'worker' },
          exclusiveKey: `${turnRunKind}:${family.child}`,
        }),
      )
      yield* Deferred.await(cli.reached)
      yield* during
    })

  const mail = (family: Family, body: string, wake = true) =>
    Effect.flatMap(Kernel, kernel => kernel.invoke(agentsSend, { to: `thread:${family.child}`, body, wake }))

  /** The child said these words, and the turn that did has ended. */
  const answered = (family: Family, words: string) =>
    Effect.gen(function* () {
      const said = yield* (yield* Kernel).stream(messagesWatch, { thread: family.child }).pipe(
        Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
        Stream.filter(message => message.author.kind === 'agent' && textPart(message) === words),
        Stream.runHead,
        Effect.timeoutOption('10 seconds'),
      )
      assert.isTrue(Option.isSome(Option.flatten(said)), `the child never said "${words}"`)
      for (const run of yield* turnsOf(family.child)) yield* ended(run)
    })

  const secondReport = (settled: Settled) =>
    SubscriptionRef.changes(settled).pipe(
      Stream.filter(runs => runs.length === 2),
      Stream.runHead,
      Effect.timeoutOption('10 seconds'),
    )

  it.live(
    'reports once the turn that reads a mail the turn before it ended without reading',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const cli = yield* makeCliTurn()
          yield* session(
            { home, settled, cli },
            Effect.gen(function* () {
              const family = yield* delegated(settled)
              const before = yield* turnsOf(family.parent)
              yield* inCliTurn(family, cli, mail(family, 'Count the pears').pipe(asClaudeCode(family)))
              yield* Deferred.succeed(cli.release, undefined)
              yield* answered(family, 'pears: 3')
              yield* secondReport(settled)
              assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears'])
              assert.lengthOf(yield* turnsOf(family.parent), before.length + 1, 'the report woke the coordinator once')
              assert.lengthOf(yield* turnsOf(family.child), 2, 'the report started no turn in the child')
              yield* reported(settled, yield* brief(family, 'Count the plums'))
              assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears', 'plums'])
            }),
          )
        }),
      ),
    patience,
  )

  it.live(
    'still reports that turn when the server restarts between the mail and the end of the turn it went into',
    () =>
      inScratch((settled, home) =>
        Effect.gen(function* () {
          const cli = yield* makeCliTurn()
          const family = yield* session(
            { home, settled, cli },
            Effect.gen(function* () {
              const started = yield* delegated(settled)
              yield* inCliTurn(started, cli, mail(started, 'Count the pears').pipe(asCoordinator(started)))

              return started
            }),
          )
          yield* Deferred.succeed(cli.release, undefined)
          yield* session(
            { home, settled, cli },
            Effect.gen(function* () {
              yield* answered(family, 'pears: 3')
              yield* secondReport(settled)
              assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'pears'])
            }),
          )
        }),
      ),
    patience,
  )

  /** `mails` reach the child during its CLI turn, the child says `words`, and only the brief after that is reported. */
  const reportsNothing = (options: {
    readonly mails: (family: Family) => Effect.Effect<unknown, unknown, Kernel>
    readonly words: string | undefined
    readonly reads?: boolean
  }) =>
    inScratch((settled, home) =>
      Effect.gen(function* () {
        const cli = yield* makeCliTurn(options.reads)
        yield* session(
          { home, settled, cli },
          Effect.gen(function* () {
            const family = yield* delegated(settled)
            yield* inCliTurn(family, cli, options.mails(family))
            yield* Deferred.succeed(cli.release, undefined)
            assert.strictEqual((yield* ended(cli.runId)).state, 'completed')
            if (options.words !== undefined) yield* answered(family, options.words)
            yield* reported(settled, yield* brief(family, 'Count the plums'))
            assert.deepStrictEqual(yield* fruitReported(family), ['apples', 'plums'])
          }),
        )
      }),
    )

  it.live(
    'reports nothing for a mail the running turn read itself',
    () => reportsNothing({ mails: family => mail(family, 'Count the pears').pipe(asCoordinator(family)), words: undefined, reads: true }),
    patience,
  )

  it.live(
    'reports nothing for a mail sent to a running turn without waking',
    () => reportsNothing({ mails: family => mail(family, 'The limes are gone', false).pipe(asCoordinator(family)), words: undefined }),
    patience,
  )

  it.live(
    'reports nothing for an unread mail of somebody else',
    () =>
      reportsNothing({
        mails: family =>
          Effect.gen(function* () {
            const stranger = yield* (yield* Kernel).invoke(threadsCreate, { title: 'a stranger' })
            yield* mail(family, 'Count the dates').pipe(asCoordinator({ ...family, parent: stranger.id }))
          }),
        words: 'dates: 3',
      }),
    patience,
  )

  it.live(
    'adds no report when the turn that read the mail wrote to the coordinator itself, also before its end',
    () =>
      reportsNothing({
        mails: family => mail(family, `Count the kiwis and mail it to thread:${family.parent} then look around`).pipe(asCoordinator(family)),
        words: 'Sent it.',
      }),
    patience,
  )
})
