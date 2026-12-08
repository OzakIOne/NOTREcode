import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * Swarm: a DAG of cheap tasks that share one prompt prefix, each on its own thread and workspace. This is S1 of
 * plans/work/swarm.md: the packet is validated and planned, and nothing starts. `swarm.plan` is a query, so a person or
 * an agent can read the layers, the claims and the estimate before a token is spent.
 */

/** Tasks one swarm plans when its config names none (D6). */
export const defaultSwarmAgents = 5
/** The ceiling `plugins.builtin.swarm.config.maxAgents` may ever raise the cap to (D6). */
export const maxSwarmAgents = 15
/** Files one task may claim: an order's limit (D4), so a packet budgets its work per file. */
const maxTaskPaths = 64
/** Tasks a packet may carry before it is refused by shape: far above the cap, so the cap's refusal names the setting. */
const maxPacketTasks = 64

const TaskKey = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/, { message: 'a task key: lowercase letters, digits and "-", starting with a letter or digit' }),
)

/** One task: a prompt suffix, the exact files it may write, and the tasks it starts after. */
const SwarmTask = Schema.Struct({
  key: TaskKey.annotate({ description: 'Stable key of this task, unique in the packet; dependsOn and swarm.status name it.' }),
  prompt: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)).annotate({
    description: 'The task’s own instructions: the tail appended to the shared `spec`, so the spec stays the byte-identical prefix.',
  }),
  own: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)))
    .check(Schema.isMaxLength(maxTaskPaths))
    .annotate({ description: 'The exact POSIX files this task may write, relative to the workspace root. 1–64 files, no glob and no directory.' }),
  dependsOn: Schema.optionalKey(Schema.Array(TaskKey)).annotate({
    description: 'Tasks that must be accepted before this one starts; their revisions are its input. Omitted means it starts with the first layer.',
  }),
  agent: Schema.optionalKey(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200))).annotate({
    description: 'Agent id (agents.list) for this task; omitted uses the plugin’s `executor` agent preset.',
  }),
  model: Schema.optionalKey(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200))).annotate({
    description: 'Model for this task; omitted uses the executor’s own. The measured runs pin deepseek-v4.1-flash.',
  }),
})
type SwarmTask = typeof SwarmTask.Type

/** The optional final task: a writing join runs on the assembled candidate before the landing, a read-only one reports after it. */
const SwarmJoin = Schema.Struct({
  prompt: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)).annotate({
    description: 'What the join is told, after every task’s answer: the integration, the conflict to resolve, or the report.',
  }),
  own: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)))
      .check(Schema.isMaxLength(maxTaskPaths))
      .annotate({ description: 'The files a writing join may write; omitted makes it read-only.' }),
  ),
})
type SwarmJoin = typeof SwarmJoin.Type

/**
 * The packet S1 accepts, as data. It pins the repository, the landing bookmark and the expected commit: a packet planned
 * against another tip is stale and refused, so the digest binds the tree the work was planned on, not only its words
 * (plans/work/swarm.md S1, B1).
 */
export const SwarmPacket = Schema.Struct({
  version: Schema.Literal(1).annotate({ description: 'The packet format: always 1, so a caller can refuse one it does not understand.' }),
  repository: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)).annotate({
    description: 'Absolute path of the jj repository the packet was planned against; the live tip of `landing` is read there.',
  }),
  landing: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/)).annotate({
    description: 'The landing bookmark the swarm stacks onto and lands through, for example `swarm/my-task`.',
  }),
  base: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)).annotate({
    description: 'The full commit of `landing` the packet was planned against. A moved bookmark refuses the packet.',
  }),
  spec: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(40_000)).annotate({
    description: 'The shared head of every task’s first message: repository context and the common instructions, byte-identical across tasks.',
  }),
  tasks: Schema.NonEmptyArray(SwarmTask)
    .check(Schema.isMaxLength(maxPacketTasks))
    .annotate({ description: 'The tasks of the swarm: 1–15 after `maxAgents`, each owning its own files and optionally depending on another.' }),
  join: Schema.optionalKey(SwarmJoin).annotate({ description: 'The optional final task: integration before the landing, or a report after it.' }),
  itemId: Schema.optionalKey(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(64))).annotate({
    description: 'The backlog item the swarm executes (`b:<id>` as backlog.list prints it). Refused when no item holds it.',
  }),
  workItems: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))).check(Schema.isMaxLength(50))).annotate({
    description: 'The workstream ids this swarm serves (`^id`); each must be held by a work file of the repository.',
  }),
})
export type SwarmPacket = typeof SwarmPacket.Type

/** One task as the canonical packet carries it: every field present and ownership sorted, so equal data is equal bytes. */
const SwarmTaskRecord = Schema.Struct({
  key: Schema.String,
  prompt: Schema.String,
  own: Schema.Array(Schema.String),
  dependsOn: Schema.Array(Schema.String),
  agent: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
})
type SwarmTaskRecord = typeof SwarmTaskRecord.Type

const SwarmJoinRecord = Schema.Struct({ prompt: Schema.String, own: Schema.Array(Schema.String) })
type SwarmJoinRecord = typeof SwarmJoinRecord.Type

/** What the digest is computed over: the packet with every optional field resolved and every set in its canonical order. */
export const SwarmPacketRecord = Schema.Struct({
  version: Schema.Literal(1),
  repository: Schema.String,
  landing: Schema.String,
  base: Schema.String,
  spec: Schema.String,
  tasks: Schema.Array(SwarmTaskRecord),
  join: Schema.NullOr(SwarmJoinRecord),
  itemId: Schema.NullOr(Schema.String),
  workItems: Schema.Array(Schema.String),
})
export type SwarmPacketRecord = typeof SwarmPacketRecord.Type

/** A token estimate over the packet's bytes; the plan calls no model, so this is arithmetic, not a measurement. */
export const SwarmEstimate = Schema.Struct({
  /** The spec's tokens: the head every child's first message shares. */
  prefixTokens: Schema.Int,
  /** Each task's suffix tokens: the tail that makes its message its own. */
  tasks: Schema.Array(Schema.Struct({ key: Schema.String, tokens: Schema.Int })),
  /** The join's suffix tokens; 0 without a join. */
  joinTokens: Schema.Int,
  /** What one child's first call sends: the prefix plus one suffix. */
  firstCallInputTokens: Schema.Int,
  /** Every task's first call plus the join's, before any cache hit. */
  totalInputTokens: Schema.Int,
})
export type SwarmEstimate = typeof SwarmEstimate.Type

/** One node of a work file, as `workstream.nodes` answers it: what a packet's `workItems` resolve to. */
const ResolvedWork = Schema.Struct({ id: Schema.String, kind: Schema.String, title: Schema.String, path: Schema.String })
type ResolvedWork = typeof ResolvedWork.Type

/** The backlog item a packet names, when it names one. */
const ResolvedItem = Schema.Struct({ id: Schema.String, title: Schema.String })

/** The plan: the canonical packet, one digest over it, the layers and the start order, and the token estimate. */
const SwarmPlan = Schema.Struct({
  ...SwarmPacketRecord.fields,
  /** SHA-256 over the canonical packet's bytes: drags the repository, the landing and the expected commit into the proof. */
  digest: Schema.String,
  /** Task keys layer by layer: every task of a layer starts together and waits only for the layers before it. */
  layers: Schema.Array(Schema.Array(Schema.String)),
  /** The order tasks start in: every layer flattened, then `join` when the packet has one. */
  startOrder: Schema.Array(Schema.String),
  estimate: SwarmEstimate,
  /** The backlog item the packet names, read once; null when it names none. */
  item: Schema.NullOr(ResolvedItem),
  /** The workstream nodes the packet serves, in the packet's order; empty when it names none. */
  work: Schema.Array(ResolvedWork),
})

/** The packet is not runnable: a cycle, overlapping or empty `own`, more tasks than `maxAgents`, an unknown item or work
 * id, or a base its landing bookmark has moved past. `message` names what is wrong, `hint` the edit or command that fixes it. */
export class SwarmRefused extends Schema.TaggedError<SwarmRefused>()('SwarmRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** How a swarm spaces its children: each next start waits for the previous child's first model response. */
const SwarmStagger = Schema.Struct({
  enabled: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Space the starts on model responses, so the provider has cached the shared prefix. Default true.' }),
  ),
  maxWaitMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120_000 })).annotate({
      description: 'The longest a next task waits for the previous first response before starting anyway. Default 3000.',
    }),
  ),
})

/**
 * The plugin's settings: a packet may ask for less than the ceiling (`maxAgents` defaults to 5 and never goes past 15),
 * and every task that names no agent runs the short, explicit `executor` preset rather than the whole tool catalog.
 */
export const SwarmOptions = Schema.Struct({
  maxAgents: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxSwarmAgents })).annotate({
      description: `Tasks one swarm may plan and start at once. Default ${defaultSwarmAgents}; the ceiling is ${maxSwarmAgents}.`,
    }),
  ),
  executor: Schema.optionalKey(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200))).annotate({
    description: 'The agent every task that names none runs: the `executor` preset (files, shell, report), never the whole catalog. Default `executor`.',
  }),
  stagger: Schema.optionalKey(SwarmStagger).annotate({ description: 'How the tasks of one layer are spaced. Default on, bounded at 3 s.' }),
})
export type SwarmOptions = typeof SwarmOptions.Type

export const swarmPlan = defineOperation({
  id: 'swarm.plan',
  kind: 'query',
  description:
    'Plans a swarm packet without starting anything: a spec shared byte for byte, a base pinned to the repository, the landing bookmark and its expected commit, and 1–15 tasks that each claim exact POSIX files (`own`) and optionally depend on another. Refuses a cycle, an unknown task dependency, overlapping or empty ownership, more tasks than `maxAgents`, a stale packet (the landing bookmark no longer points at `base`), and an `itemId` or `workItems` no store or work file holds, naming the fix for each. Returns the canonical packet, one SHA-256 digest, the task layers and start order, and a token estimate. Read-only: starts no thread, workspace or run and spends nothing.',
  input: SwarmPacket,
  output: SwarmPlan,
  error: SwarmRefused,
})

/** One task the swarm actually started: its thread, its turn's run and the workspace that run works in. */
const SwarmTaskStarted = Schema.Struct({
  key: Schema.String,
  threadId: Schema.String,
  runId: Schema.String,
  workspace: Schema.NullOr(Schema.String),
  /** The commit its workspace branched from: the packet's base in S2, its input revision once a layer stacks (S3). */
  base: Schema.NullOr(Schema.String),
})

/** What `swarm.start` answered: the swarm run and each task's thread, run and workspace, started together. */
const SwarmStarted = Schema.Struct({
  /** The `swarm.run` run every task's turn is journaled under (`runs.children`), and `swarm.status` reads. */
  runId: Schema.String,
  digest: Schema.String,
  layers: Schema.Array(Schema.Array(Schema.String)),
  startOrder: Schema.Array(Schema.String),
  tasks: Schema.Array(SwarmTaskStarted),
  /** What happens next, in the user's words: follow with `swarm.status`, nothing lands yet. */
  note: Schema.String,
})

/** The packet, the one layer S2 starts, and the agent every task that names none runs. */
export const SwarmStart = defineOperation({
  id: 'swarm.start',
  kind: 'mutation',
  description:
    'Starts a planned swarm: every task of the first layer gets its own thread and its own JJ workspace from the packet’s base, and its own agent turn whose first message is the packet’s `spec` byte for byte followed by `task <key>: <prompt>`. Each task’s run is journaled as a child of one `swarm.run` run (`runs.children`), so the whole fan-out is one tree. Spaced on each previous task’s first model response, so the provider has cached the prefix they share. S2 starts one layer only: a packet with a dependency is refused until S3 stacks layers. Refuses everything `swarm.plan` refuses, and starts nothing when it refuses. Spends one model turn per task: runs only when the user asked.',
  input: Schema.Struct({
    ...SwarmPacket.fields,
    threadId: Schema.optionalKey(Schema.String).annotate({ description: 'The coordinator thread the pack is started from; defaults to the calling thread.' }),
    agent: Schema.optionalKey(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200))).annotate({
      description: 'Agent every task that names none runs. Default the plugin’s `executor`.',
    }),
    model: Schema.optionalKey(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200))).annotate({
      description: 'Model every task that names none runs, as `provider/model`. Default the agent’s own route.',
    }),
  }),
  output: SwarmStarted,
  error: SwarmRefused,
})

/** One task's state as `swarm.status` reports it. */
export const SwarmTaskState = Schema.Struct({
  key: Schema.String,
  /** The packet’s claim, as the task declared it. */
  own: Schema.Array(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  /** The run’s state (`runs.get`): queued, running, waiting, paused, completed, failed or cancelled; unknown without a run. */
  state: Schema.String,
  /** 1 in S2: a retry is a new attempt and lands in S4. */
  attempt: Schema.Int,
  workspace: Schema.NullOr(Schema.String),
  /** The commit the workspace branched from. */
  base: Schema.NullOr(Schema.String),
  /** Every path the task actually changed against its input revision, a rename’s two endpoints kept apart (G10). */
  changedPaths: Schema.Array(Schema.Struct({ path: Schema.String, previousPath: Schema.NullOr(Schema.String), status: Schema.String })),
  /** The changed paths that are not inside `own`: a claim escape, which fails the task at the merge (S3), never the write. */
  escaped: Schema.Array(Schema.String),
  /** What the task’s thread spent, from `usage.report`. */
  usage: Schema.NullOr(
    Schema.Struct({
      calls: Schema.Int,
      inputTokens: Schema.Int,
      outputTokens: Schema.Int,
      cachedTokens: Schema.Int,
      cacheWriteTokens: Schema.Int,
      costMicros: Schema.Int,
    }),
  ),
  /** The frozen prefix `agent.context` reports: system prompt plus tools. Equal across tasks is the first assertion. */
  prefix: Schema.NullOr(Schema.Struct({ hash: Schema.String, tokens: Schema.Int })),
  /** The task’s first model call, from `usage.requests`: the empirical cache proof, per task. */
  firstCall: Schema.NullOr(Schema.Struct({ cachedTokens: Schema.Int, inputTokens: Schema.Int, at: Schema.Number })),
})
export type SwarmTaskState = typeof SwarmTaskState.Type

/** The cached share of its own input a second task's first call must reach: the shared head is all but its ~40-token tail. */
export const prefixShareThreshold = 0.9

const SwarmStatus = Schema.Struct({
  runId: Schema.String,
  /** The swarm run’s state: the fan-out is open until every task’s turn settled. */
  state: Schema.String,
  digest: Schema.String,
  layers: Schema.Array(Schema.Array(Schema.String)),
  startOrder: Schema.Array(Schema.String),
  tasks: Schema.Array(SwarmTaskState),
  /**
   * The prefix proof over the started tasks: every task’s `prefix.hash` equal, and the **second task’s first call**
   * serving most of its prompt from the shared prefix. Null until two tasks have a context and a first call.
   */
  prefixProof: Schema.NullOr(
    Schema.Struct({
      /** Every task reports the same frozen prefix. */
      shared: Schema.Boolean,
      /** The distinct hashes read, so a mismatch names what differed. */
      hashes: Schema.Array(Schema.String),
      /**
       * The estimated tokens the shared prefix holds, for the record: the tasks’ `prefix.tokens` plus the packet’s
       * `spec`. The pass rule reads the call's own measured input instead, because this arithmetic (4 characters to a
       * token) over-counts the provider's tokens and can exceed the whole call.
       */
      atLeast: Schema.Int,
      /**
       * The second task’s first call: its cached and input tokens, the cached share, and whether the shared prefix was
       * served. The pass rule is the measured share (`cachedTokens / inputTokens ≥ prefixShareThreshold`), not a
       * nonzero count and not the estimate: the call's tail is a few dozen tokens of a several-thousand-token prompt.
       */
      secondCall: Schema.NullOr(
        Schema.Struct({
          key: Schema.String,
          cachedTokens: Schema.Int,
          inputTokens: Schema.Int,
          cachedShare: Schema.Number,
          passes: Schema.Boolean,
        }),
      ),
    }),
  ),
  /** What actually ran at once: the peak overlap of the tasks’ recorded run lifetimes, and how many run now. */
  concurrency: Schema.Struct({ running: Schema.Int, peak: Schema.Int }),
  /** The landing is S3: nothing is stacked or landed by S2. */
  landing: Schema.Null,
})

export const SwarmStatusQuery = defineOperation({
  id: 'swarm.status',
  kind: 'query',
  description:
    'The swarm of one `swarm.run` run, read from what it left: each task’s thread, run state and attempt, its workspace and the paths it actually changed against its input revision, the paths outside its `own` claim, its tokens and cost, its frozen prefix hash and its first model call’s cached tokens, plus the prefix proof (every hash equal, and the second task’s first call cached at least system + tools + spec) and the observed concurrency. Read-only.',
  input: Schema.Struct({ runId: Schema.String.annotate({ description: 'The `swarm.run` run `swarm.start` answered.' }) }),
  output: SwarmStatus,
  error: SwarmRefused,
})

export const operations = [swarmPlan, SwarmStart, SwarmStatusQuery]
