/**
 * A round whose instruction was already posted, or whose turn already started, is retried without repeating either.
 *
 * A round is one journaled activity, but two of its effects live outside the journal: the instruction message on the plan's
 * thread and the `agent.turn` it starts. A crash between either effect and the round's commit used to repeat both on the
 * retry — a second message the agent answers again, and a second turn nobody asked for. The round's journal key is the
 * identity that fixes it: the instruction is posted under a correlation derived from it and the turn is started with a run
 * id derived from it, so a retry finds what it already did. Real SQLite, the real runs engine, the real plans plugin and a
 * scripted `agent.run` (a plugin, not a mock) that starts a real `agent.turn` row and can stop the round at either point.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Message, type MessagePart, messagesList, threadsCreate } from '@maocode/threads/contracts'
import { AgentLoopSettings, agentRun, ThreadSettings, turnRunKind } from '@maocode/agent-loop'
import { CallerGrant, contribute, CurrentInvocation, definePlugin, Kernel, type KernelShape, type Plugin } from '@maocode/kernel'
import { type CheckDefinition, ProjectChecksOptions } from '@maocode/project-checks/contracts'
import { projectChecksPlugin } from '@maocode/project-checks'
import { runsList, runsRetry, runsStart } from '@maocode/runs'
import { builtin, builtinPlugins, local, type RuntimeServices } from '@maocode/runtime'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Ref, Schema, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { type PlanDefinition, plansStart } from '../src/index.ts'
import { plansPlugin } from '../src/index.ts'
import { alice } from './harness.ts'

/**
 * Real SQLite migrations, the built-ins and the run worker: measured over the 2 s default on a cold cache.
 */
const SLOW = 30_000

const NoConfig = Schema.Struct({})

/** A scratch home and the directory a `Checks` condition spawns its checks in. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-plan-round-' })
  return { root, home: path.join(root, 'home') }
})

/** The `workspaceRoot` a scenario's checks run in: the only implementation, so nothing outranks it. */
const scratchWorkspace = (root: string) =>
  definePlugin({
    id: 'plans-test-workspace',
    version: '0.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'plans-test', strength: 'normal', run: () => Effect.succeed({ root }) })]),
  })

/** What the scripted agent does with one `agent.run` call. Every case leaves the same thing behind: a real turn row. */
type RoundFault =
  /** Runs the native loop (`agent.run`'s own implementation), so the caller's grant decides. */
  | 'native'
  /** Crashes after the instruction was posted and before any turn row exists: the round never commits. */
  | 'die-before-turn'
  /** Starts the turn row, then crashes before the round commits: the turn exists, the round does not. */
  | 'die-after-turn-row'
  /** Starts the turn row and returns: the ordinary case. */
  | 'start'

/** The turn a scripted start journals: a well-formed `agent.turn` input, encoded as the JSON a run row carries. */
const turnInputOf = (threadId: string) =>
  Schema.decodeUnknownSync(Schema.Json)({ threadId, agent: 'default', model: 'offline/offline', user: alice.participant, project: null })

/**
 * The scripted `agent.run`: it starts a real `agent.turn` row instead of calling a model, so a scenario can count turns and
 * adopt one by id, and it crashes at the two points a retried round has to survive.
 */
const scriptedAgent = (input: { readonly faults: Ref.Ref<ReadonlyArray<RoundFault>>; readonly calls: Ref.Ref<ReadonlyArray<string | null>> }) =>
  definePlugin({
    id: 'plans-scripted-agent',
    version: '0.0.0',
    setup: Effect.succeed([
      contribute(agentRun).impl({
        name: 'scripted',
        strength: 'normal',
        overrides: ['agent-loop/native'],
        run: (call, previous) =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fault = yield* Ref.modify(input.faults, queue => [queue[0] ?? 'start', queue.slice(1)])
            yield* Ref.update(input.calls, seen => [...seen, call.runId ?? null])
            if (fault === 'native')
              return yield* Option.match(previous, {
                onNone: () => Effect.die('no native agent.run implementation to run this turn'),
                onSome: native => native(call),
              })
            if (fault === 'die-before-turn') return yield* Effect.die('crashed after the instruction, before the turn')
            // A round starts its turn under the run id it derived, which is how a retry finds the row again.
            const runId = call.runId
            if (runId === undefined) return yield* Effect.die('the round asked for a turn without naming its run id')
            const started = yield* (
              kernel
                .invoke(runsStart, { kind: turnRunKind, input: turnInputOf(call.threadId), threadId: call.threadId, runId })
                // A fixture's bookkeeping failure is a broken test, not a scenario: it must not read as a turn refusal.
                .pipe(Effect.orDie)
            )
            if (fault === 'die-after-turn-row') return yield* Effect.die('crashed after the turn row, before the round committed')
            return { runId: started.runId, started: true, state: started.state }
          }),
      }),
    ]),
  })

/**
 * One process lifetime on `home`: the local runtime without the plugins a plan would rather drive itself (goals, decide,
 * triggers, delegation), with this plugin under test, the project's checks and the scripted agent beside it. The agent loop
 * stays loaded because `agent.turn` — the kind the round's turn runs as — is registered there.
 */
const session = <A, E>(input: {
  readonly home: string
  readonly root: string
  readonly definitions: ReadonlyArray<CheckDefinition>
  readonly plugins: ReadonlyArray<Plugin<RuntimeServices>>
  readonly use: Effect.Effect<A, E, Kernel | Scope.Scope | SqlClient.SqlClient>
}) => {
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(entry => !['plans', 'goals', 'decide', 'triggers', 'delegation', 'advisor', 'project-checks'].includes(entry.id)),
      builtin({ id: 'plans', description: 'Plans under test.', enabledByDefault: true, config: NoConfig, plugins: () => [plansPlugin()] }),
      // The loop defines `agent.run` and registers `agent.turn`, the kind a round's turn runs as. It loads lazily, as the
      // real profile loads it, so this file never imports the loop's module graph itself.
      builtin({
        id: 'agent-loop',
        description: 'The native agent loop, for the kind and the operation a round calls.',
        enabledByDefault: true,
        config: AgentLoopSettings,
        threadSettings: ThreadSettings.fields,
        load: async () => [(await import('@maocode/agent-loop')).agentLoopPlugin()],
      }),
      builtin({
        id: 'project-checks',
        description: 'The checks a scenario declares.',
        enabledByDefault: true,
        config: ProjectChecksOptions,
        plugins: () => [projectChecksPlugin({ checks: [...input.definitions] })],
      }),
      builtin({
        id: 'plans-test-workspace',
        description: 'A scratch workspace for the checks a scenario declares.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [scratchWorkspace(input.root)],
      }),
    ],
    plugins: input.plugins,
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: input.home } })))
  return input.use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

interface Fixture {
  readonly kernel: KernelShape
  readonly faults: Ref.Ref<ReadonlyArray<RoundFault>>
  readonly calls: Ref.Ref<ReadonlyArray<string | null>>
}

const scenario = (title: string, body: (fixture: Fixture) => Effect.Effect<void, unknown, SqlClient.SqlClient>, definitions: ReadonlyArray<CheckDefinition>) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const { root, home } = yield* scratch
        const faults = yield* Ref.make<ReadonlyArray<RoundFault>>([])
        const calls = yield* Ref.make<ReadonlyArray<string | null>>([])
        yield* session({
          home,
          root,
          definitions,
          plugins: [scriptedAgent({ faults, calls })],
          use: Effect.gen(function* () {
            yield* body({ kernel: yield* Kernel, faults, calls })
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    SLOW,
  )

/** The `plan.step` extension a round posts its instruction with, decoded rather than reached into as raw JSON. */
const StepExtension = Schema.Struct({ round: Schema.Number })
const decodeStepExtension = Schema.decodeUnknownOption(StepExtension)
const stepExtensionOf = (part: MessagePart) => (part._tag === 'Extension' && part.kind === 'plan.step' ? decodeStepExtension(part.data) : Option.none())

const threadOf = (kernel: KernelShape, title: string) => kernel.invoke(threadsCreate, { title })

/** The instruction, as a one-step plan whose condition is one of the scenario's own checks. */
const planOf = (instruction: string, check: string, loop?: PlanDefinition['steps'][number]['loop']): PlanDefinition => {
  const step: PlanDefinition['steps'][number] = {
    key: 'fix',
    title: 'Fix the duplicate charge',
    do: instruction,
    condition: { _tag: 'Checks', checks: [check] },
  }
  return { title: 'Prove the round is retried once', steps: [loop === undefined ? step : { ...step, loop }] }
}

/** The messages whose step extension names `round`: what one round actually posted, whatever its text. */
const instructionsOf = (messages: ReadonlyArray<Message>, round: number) =>
  messages.filter(message => message.parts.some(part => Option.exists(stepExtensionOf(part), data => data.round === round)))

const messagesIn = (kernel: KernelShape, threadId: string) =>
  kernel.invoke(messagesList, { thread: threadId, limit: 100 }).pipe(Effect.map(page => page.messages))

/** Every `agent.turn` row the round's turns created on this thread: one round, one turn. */
const turnsIn = (kernel: KernelShape, threadId: string) => kernel.invoke(runsList, { kind: turnRunKind, threadId, limit: 100 })

describe('a do round retried after its instruction was posted', () => {
  scenario(
    'a crash after the instruction and before the turn costs one message and one turn, not two',
    ({ kernel, faults }) =>
      Effect.gen(function* () {
        const instruction = 'Fix the duplicate charge and keep the test that caught it.'
        const thread = yield* threadOf(kernel, 'a round that crashes before its turn')
        // The first attempt posts the instruction, then crashes: the round never commits, so the plan run fails.
        yield* Ref.set(faults, ['die-before-turn'])
        const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan: planOf(instruction, 'green') })
        assert.strictEqual(started.state, 'failed', 'a crash inside the round leaves the plan run failed, ready for runs.retry')
        const before = yield* messagesIn(kernel, thread.id)
        assert.strictEqual(instructionsOf(before, 1).length, 1, 'the crashed attempt really posted its instruction')
        assert.deepStrictEqual(yield* turnsIn(kernel, thread.id), [], 'and never reached a turn')

        yield* kernel.invoke(runsRetry, { runId: started.runId })

        const after = yield* messagesIn(kernel, thread.id)
        assert.strictEqual(instructionsOf(after, 1).length, 1, 'the retried round reuses the instruction it already posted instead of posting a second one')
        const turns = yield* turnsIn(kernel, thread.id)
        assert.strictEqual(turns.length, 1, 'and runs exactly one turn for that instruction')
      }),
    [{ id: 'green', command: 'echo', args: ['ok'] }],
  )

  scenario(
    'a crash after the turn row exists adopts that turn instead of starting a second',
    ({ kernel, faults, calls }) =>
      Effect.gen(function* () {
        const instruction = 'Fix the duplicate charge and keep the test that caught it.'
        const thread = yield* threadOf(kernel, 'a round that crashes after its turn started')
        yield* Ref.set(faults, ['die-after-turn-row'])
        const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan: planOf(instruction, 'green') })
        assert.strictEqual(started.state, 'failed')
        const [first] = yield* turnsIn(kernel, thread.id)
        assert.isDefined(first, 'the crashed attempt left the turn row it started')

        yield* kernel.invoke(runsRetry, { runId: started.runId })

        const turns = yield* turnsIn(kernel, thread.id)
        assert.deepStrictEqual(
          turns.map(turn => turn.runId),
          [first.runId],
          'the retried round adopts the turn that already exists rather than starting a second one',
        )
        assert.deepStrictEqual(yield* Ref.get(calls), [first.runId], 'agent.run was called once, with the id the round derived')
        assert.strictEqual(instructionsOf(yield* messagesIn(kernel, thread.id), 1).length, 1, 'and the instruction is still one message')
      }),
    [{ id: 'green', command: 'echo', args: ['ok'] }],
  )

  scenario(
    'a second round of the same step gets its own instruction and its own turn',
    ({ kernel }) =>
      Effect.gen(function* () {
        const instruction = 'Fix the duplicate charge and keep the test that caught it.'
        const thread = yield* threadOf(kernel, 'two rounds of one step')
        // The step's own condition fails once (the first run of the check writes the flag), so round 2 is a real second round.
        const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan: planOf(instruction, 'flip', { maxRounds: 3 }) })
        assert.strictEqual(started.state, 'completed', 'the second round passed the check the first one left failing')

        const messages = yield* messagesIn(kernel, thread.id)
        assert.strictEqual(instructionsOf(messages, 1).length, 1)
        assert.strictEqual(instructionsOf(messages, 2).length, 1)
        assert.notStrictEqual(
          instructionsOf(messages, 1)[0]?.correlationId,
          instructionsOf(messages, 2)[0]?.correlationId,
          'each round posts under its own correlation',
        )
        const turns = yield* turnsIn(kernel, thread.id)
        assert.strictEqual(turns.length, 2, 'each round runs its own turn')
        assert.notStrictEqual(turns[0]?.runId, turns[1]?.runId, 'and two rounds never share a turn id')
      }),
    [{ id: 'flip', command: 'sh', args: ['-c', 'if [ -f flip-flag ]; then exit 0; else : > flip-flag; exit 1; fi'] }],
  )

  scenario(
    'a narrowed grant refuses the turn exactly as before: no turn row, one instruction',
    ({ kernel, faults }) =>
      Effect.gen(function* () {
        const instruction = 'Fix the duplicate charge and keep the test that caught it.'
        const thread = yield* threadOf(kernel, 'a caller that may not run a turn')
        yield* Ref.set(faults, ['native', 'native'])
        // The caller keeps the plan and its instruction, and loses the turn: `agent.run` is not on its grant.
        const started = yield* kernel
          .invoke(plansStart, { threadId: thread.id, plan: planOf(instruction, 'red', { maxRounds: 1 }) })
          .pipe(Effect.provideService(CallerGrant, new Set(['plans.start', 'messages.send', 'runs.get'])))
        assert.strictEqual(started.state, 'waiting', 'the step parked on its round cap instead of proceeding without its turn')
        assert.deepStrictEqual(yield* turnsIn(kernel, thread.id), [], 'the narrowed caller started no turn of its own')
        assert.strictEqual(instructionsOf(yield* messagesIn(kernel, thread.id), 1).length, 1, 'and the instruction it may post stays one message')
      }),
    [{ id: 'red', command: 'sh', args: ['-c', 'exit 1'] }],
  )
})
