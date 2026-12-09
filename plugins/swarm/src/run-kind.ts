import { Kernel } from '@maocode/kernel'
import { type ChildSpec, startChildren, type Stagger } from '@maocode/fanout'
import { activity, RunScope } from '@maocode/runs/authoring'
import { runsGet } from '@maocode/runs/contracts'
import { Effect, Schema } from 'effect'

/**
 * The `swarm.run` kind: one durable run per started swarm, and every task a **child run of it with its own thread**
 * (B3 of plans/work/swarm.md §9: the child API inherits the parent's thread, so a plain `agent.run` would leave
 * `runs.children` empty and §7's run tree with nothing to link).
 *
 * The body fans the tasks out once, journaled as one activity (a replay returns the started rows instead of creating a
 * second set of threads), then parks on each child's settle. It never blocks on a task's model call: `agent.run` starts
 * the turn in its own fiber and answers at once, so the whole layer runs at the same time.
 */

type MutableChildSpec = { -readonly [Key in keyof ChildSpec]: ChildSpec[Key] }

/** One task the body starts: what the prompt is made of and who runs it. */
const SwarmRunTask = Schema.Struct({
  key: Schema.String,
  /** The task's layer: the run body starts layer 0, and `swarm.land` starts every later layer once the one before is accepted. */
  layer: Schema.Int,
  title: Schema.String,
  text: Schema.String,
  /** The exact files the task claims: `swarm.status` reports what it actually changed against them. */
  own: Schema.Array(Schema.String),
  agent: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
})

/** The packet's optional join, journaled with the run so both the writing and the read-only tail can start from it. */
const SwarmRunJoin = Schema.Struct({
  prompt: Schema.String,
  /** The files a writing join may write; empty makes it read-only. */
  own: Schema.Array(Schema.String),
})

const SwarmRunInput = Schema.Struct({
  digest: Schema.String,
  repository: Schema.String,
  /** The landing bookmark the swarm stacks from and lands on; the first layer's workspaces branch from it. */
  landing: Schema.String,
  /** The commit `landing` pointed at when the packet was planned: every task's claim is compared with an input at or below it. */
  base: Schema.String,
  spec: Schema.String,
  /** The agent every task that names none runs. */
  executor: Schema.String,
  /** Task keys layer by layer, as the planner ordered them. */
  layers: Schema.Array(Schema.Array(Schema.String)),
  tasks: Schema.Array(SwarmRunTask),
  join: Schema.NullOr(SwarmRunJoin),
})
type SwarmRunInput = typeof SwarmRunInput.Type

/** The task run id of one task, or the join's, both named by the parent so `swarm.status` maps a child without a table. */
export const joinRunIdOf = (swarmRunId: string) => `${swarmRunId}/join`

/** One child as the fan-out journaled it: the activity's own output, so a replay reads it instead of starting more. */
const StartedChild = Schema.Struct({
  index: Schema.Int,
  threadId: Schema.String,
  runId: Schema.String,
  workspace: Schema.NullOr(Schema.String),
  base: Schema.NullOr(Schema.String),
})

const SwarmRunOutput = Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ key: Schema.String, threadId: Schema.String, runId: Schema.String, workspace: Schema.NullOr(Schema.String) })),
})

/** What `swarm.start` and `swarm.status` name between them: the kind, its codecs, two prompt helpers and its body. */
export class SwarmRun {
  static readonly kind = 'swarm.run'
  static readonly input = SwarmRunInput
  static readonly output = SwarmRunOutput

  /** The turn run id of one task: named by the parent, so `swarm.status` maps a child to its task without a table. */
  static readonly taskRunIdOf = (swarmRunId: string, key: string) => `${swarmRunId}/task:${key}`

  /** One task's text: the packet's spec byte for byte, then the task's own tail. The shared prefix is everything before it. */
  static readonly taskTextOf = (spec: string, task: { readonly key: string; readonly prompt: string }) => `${spec}\n\ntask ${task.key}: ${task.prompt}`

  /** The join's text: the same shared head, then the join's own tail, so the join reuses the cached prefix too. */
  static readonly joinTextOf = (spec: string, join: { readonly prompt: string }) => `${spec}\n\njoin: ${join.prompt}`

  /**
   * The body: fan out once, wait for every task, report where each ended. A run that fails keeps the tasks that already
   * started as evidence; their turns settle on their own.
   */
  static readonly run = (stagger: Stagger, input: SwarmRunInput) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const scope = yield* RunScope
      const started = yield* activity(
        'fan-out',
        () =>
          startChildren({
            children: input.tasks
              .filter(task => task.layer === 0)
              .map(task => {
                const child: MutableChildSpec = {
                  title: task.title,
                  text: task.text,
                  runId: SwarmRun.taskRunIdOf(scope.runId, task.key),
                  parentRunId: scope.runId,
                  agent: task.agent ?? input.executor,
                }
                if (task.model !== null) child.model = task.model
                return child
              }),
            project: input.repository,
            isolated: true,
            // The landing bookmark, not the packet's commit: a workspace's base is what `workspaces.stack` later stacks from
            // and what `workspaces.stackLand` moves, so the first layer has to share the one the swarm lands on.
            base: input.landing,
            stagger,
            suffixNoun: 'task',
          }),
        { output: Schema.Array(StartedChild) },
      )
      // Each child's settle wakes this run (`runs`' child wait); an already settled one returns at once, so a replay
      // walks the same list without waiting twice.
      yield* Effect.forEach(started, child => scope.awaitChild(child.runId), { discard: true })
      const tasks = yield* Effect.forEach(started, child => {
        const task = input.tasks[child.index]
        return Effect.map(kernel.invoke(runsGet, { runId: child.runId }), () => ({
          key: task?.key ?? child.runId,
          threadId: child.threadId,
          runId: child.runId,
          workspace: child.workspace,
        }))
      })
      return { tasks }
    }).pipe(Effect.withSpan('swarm run'))
}
