import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { contribute, CurrentInvocation, definePlugin, type Invocation, Kernel } from '@notrecode/kernel'
import { type CheckDefinition, ProjectChecksOptions } from '@notrecode/project-checks/contracts'
import { projectChecksPlugin } from '@notrecode/project-checks'
import { builtin, builtinPlugins, local } from '@notrecode/runtime'
import { runsWatch } from '@notrecode/runs'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { ConfigProvider, Effect, Layer, Ref, Result, Schema, type Scope, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { plansPlugin } from '../src/index.ts'

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'test' }

export { alice }

/** An agent calling from inside a turn of `thread`, as the agent loop calls its tools. */
export const agentIn = (thread: string): Invocation => ({
  participant: { id: 'agent:default', kind: 'agent', onBehalfOf: alice.participant },
  scope: { thread },
  correlationId: 'agent-test',
})

const NoConfig = Schema.Struct({})

/** The `workspaceRoot` a scenario's checks run in: the only implementation, so nothing outranks it. */
const scratchWorkspace = (root: string) =>
  definePlugin({
    id: 'plans-test-workspace',
    version: '0.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([
      contribute(workspaceRoot).impl({
        name: 'plans-test',
        strength: 'normal',
        run: () => Effect.succeed({ root }),
      }),
    ]),
  })

/**
 * One process lifetime on `home`: the local runtime (threads, runs, agent plan, mcp…) with this plugin under test. The
 * goals, decide, triggers and delegation builtins stay out: a plan in this suite runs its own steps, with no round
 * driver and no judge. `checks` loads project-checks with the checks a scenario declares, since `checks.*` is off by
 * default and a `Checks` condition is exactly what those scenarios exercise. The plans builtin is replaced by the plugin
 * instance under test, so setup is the real one.
 */
/** Where a scenario's checks run: a scratch directory, so `checks.run` has a real root to spawn in. */
export interface ChecksFixture {
  readonly root: string
  readonly definitions: ReadonlyArray<CheckDefinition>
}

/**
 * A stand-in for the agent loop that counts the turns a plan asks for. The probe's whole claim is "a guard that already
 * holds costs no model call", so the test counts `agent.run` calls instead of tokens: with the real loop out of the
 * runtime, one call here is one agent round a plan would have spent.
 */
export interface TurnCounter {
  readonly calls: Ref.Ref<number>
}

export const turnCounter = Effect.map(Ref.make(0), calls => ({ calls }))

const countingAgent = (counter: TurnCounter) =>
  definePlugin({
    id: 'plans-test-agent',
    version: '0.0.0',
    operations: [agentRun],
    setup: Effect.succeed([
      contribute(agentRun).impl({
        name: 'counting',
        run: input => Ref.update(counter.calls, calls => calls + 1).pipe(Effect.as({ runId: input.runId ?? 'counting-turn', started: true, state: 'completed' })),
      }),
    ]),
  })

export const session = <A, E>(input: {
  readonly home: string
  readonly checks?: ChecksFixture
  /** Replaces the agent loop with a turn counter: a plan round then costs one countable call and never a model. */
  readonly agent?: TurnCounter
  readonly use: Effect.Effect<A, E, Kernel | Scope.Scope | SqlClient.SqlClient>
}) => {
  const agent = input.agent
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(
        entry => !['plans', 'goals', 'decide', 'triggers', 'delegation', 'advisor', 'project-checks'].includes(entry.id) && !(agent !== undefined && entry.id === 'agent-loop'),
      ),
      builtin({ id: 'plans', description: 'Plans under test.', enabledByDefault: true, config: NoConfig, plugins: () => [plansPlugin()] }),
      ...(agent === undefined
        ? []
        : [
            builtin({
              id: 'plans-test-agent',
              description: 'A counting agent loop, not a model.',
              enabledByDefault: true,
              config: NoConfig,
              plugins: () => [countingAgent(agent)],
            }),
          ]),
      ...(input.checks === undefined
        ? []
        : [
            builtin({
              id: 'project-checks',
              description: 'Project checks under test.',
              enabledByDefault: true,
              config: ProjectChecksOptions,
              plugins: () => [projectChecksPlugin({ checks: [...(input.checks?.definitions ?? [])] })],
            }),
            // `checks.run` spawns in the thread's workspace, which a thread of a project-less home has none of: this
            // fixture says where it works, the way tools-core or workspace-jj does in an installation.
            builtin({
              id: 'plans-test-workspace',
              description: 'A scratch workspace for the checks a scenario declares.',
              enabledByDefault: true,
              config: NoConfig,
              plugins: () => [scratchWorkspace(input.checks?.root ?? '')],
            }),
          ]),
    ],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: input.home } })))
  return input.use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

/**
 * A plan parks in `waiting` before and after every wait, so a test cannot tell "the signal landed" from "it did not" by
 * state alone: it waits on the lifecycle event that names what the run waits for. Every wait here is on a run event, not
 * on a timer.
 */
const lifecycle = (runId: string) =>
  Stream.unwrap(
    Effect.map(Effect.service(Kernel), kernel =>
      kernel
        .stream(runsWatch, { runId })
        .pipe(Stream.filterMap(entry => (entry.event._tag === 'Lifecycle' ? Result.succeed(entry.event) : Result.fail(entry.event)))),
    ),
  )

/** Waits until the plan parks on a person's gate. */
export const untilApproval = (runId: string) =>
  lifecycle(runId).pipe(
    Stream.filter(entry => entry.pendingApproval !== null),
    Stream.runHead,
  )

/** Waits until the plan parks on `plan.extend` (its round cap, a stall, a condition it cannot run, a rejection). */
export const untilParked = (runId: string) =>
  lifecycle(runId).pipe(
    Stream.filter(entry => entry.pendingWait?.event === 'plan.extend'),
    Stream.runHead,
  )

/** Waits until the run reaches `state`. */
export const untilState = (runId: string, state: string) =>
  lifecycle(runId).pipe(
    Stream.filter(entry => entry.state === state),
    Stream.runHead,
  )
