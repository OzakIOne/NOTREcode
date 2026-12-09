import { agentContext } from '@maocode/agent-loop/context'
import { backlogGet } from '@maocode/backlog/contracts'
import { firstModelResponse, makeStagger } from '@maocode/fanout'
import { contribute, definePlugin, Kernel, type KernelShape, whenLoaded } from '@maocode/kernel'
import { usageRequests } from '@maocode/observability/contracts'
import { runKind } from '@maocode/runs/authoring'
import { runsChildren, runsGet, runsStart } from '@maocode/runs/contracts'
import { usageReport } from '@maocode/runtime-contracts/usage'
import { vcsLog, workspacesGet, workspacesPaths } from '@maocode/workspace-jj/contracts'
import { workstreamNodes } from '@maocode/workstream/contracts'
import { Context, Effect, Layer, Option, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import {
  defaultSwarmAgents,
  operations,
  prefixShareThreshold,
  SwarmOptions,
  swarmPlan,
  SwarmRefused,
  SwarmStart,
  type SwarmPacket,
  SwarmPacketRecord,
  SwarmStatusQuery,
  type SwarmTaskState,
} from './contracts.ts'
import { exposures } from './exposures.ts'
import { SwarmPlan } from './plan.ts'
import { SwarmRun } from './run-kind.ts'

/** The bytes a digest hashes: UTF-8 text, so the encoding is the same on every runtime. */
const encoder = new TextEncoder()

/** The canonical JSON of the packet the digest covers: field order fixed by the Schema, equal data is equal bytes. */
const encodeCanonical = Schema.encodeSync(Schema.toCodecJson(SwarmPacketRecord))

/** A failure another plugin answered, read for the one line a refusal can show without its whole cause. */
const FailureShape = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
const decodeFailure = Schema.decodeUnknownOption(FailureShape)

const describeFailure = (error: unknown): string => {
  const named = Option.getOrUndefined(decodeFailure(error))
  if (named === undefined) return 'the read failed'
  return named.message ?? named._tag ?? 'the read failed'
}

const hintOf = (error: unknown): string | undefined => Option.map(decodeFailure(error), named => named.hint).pipe(Option.getOrUndefined)

type MutableRunStart = { -readonly [Key in keyof typeof runsStart.input.Type]: (typeof runsStart.input.Type)[Key] }

type MutablePacket = { -readonly [Key in keyof SwarmPacket]: SwarmPacket[Key] }

/** The packet fields a start input carries beside its own options. */
const packetOf = (input: typeof SwarmStart.input.Type): SwarmPacket => {
  const packet: MutablePacket = {
    version: input.version,
    repository: input.repository,
    landing: input.landing,
    base: input.base,
    spec: input.spec,
    tasks: input.tasks,
  }
  if (input.join !== undefined) packet.join = input.join
  if (input.itemId !== undefined) packet.itemId = input.itemId
  if (input.workItems !== undefined) packet.workItems = input.workItems
  return packet
}

/** The run's input as the run row stored it: what `swarm.status` reads the tasks and the spec from. */
const decodeRunInput = Schema.decodeUnknownOption(SwarmRun.input)

/** One usage page's oldest request: a thread's **first** model call is the one a cache proof reads. */
const oldestOf = (entries: ReadonlyArray<{ readonly at: number; readonly cachedTokens: number; readonly inputTokens: number }>) =>
  entries.reduce<(typeof entries)[number] | undefined>((oldest, entry) => (oldest === undefined || entry.at < oldest.at ? entry : oldest), undefined)

/**
 * Swarm (`swarm.*`). S1 shipped the plan; S2 starts one layer: every task on its own thread and workspace off the
 * packet's base, its first message the packet's `spec` byte for byte then `task <key>: <prompt>`, its run journaled as a
 * child of one `swarm.run` run, spaced on the previous task's first model response so the shared prefix is cached. The
 * claim is read after the fact from `workspaces.paths` (G10): a path outside a task's `own` is reported, never blocked.
 * The plugin is off until an installation enables it (`plugins.builtin.swarm.enabled`).
 */
export const swarmPlugin = (options: SwarmOptions = {}) =>
  definePlugin({
    id: 'swarm',
    version: '0.2.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(SwarmOptions)(options)
      const maxAgents = settings.maxAgents ?? defaultSwarmAgents
      const executor = settings.executor ?? 'executor'
      // The cache entry exists once the previous task's call finishes: measured on the gateway, spacing on its first
      // element started the next task before the prefix was committed (see `@maocode/fanout`'s `releaseOn`).
      const stagger = yield* makeStagger({ ...settings.stagger, releaseOn: 'call-completed' })
      // A digest hashes the packet's canonical bytes: WebCrypto when the runtime provides it, the same implementation the
      // plugin host records content hashes with otherwise.
      const provided = yield* Effect.serviceOption(Digest.Digest)
      const digest = Option.isSome(provided) ? provided.value : Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)

      /** The backlog item a packet names, read once; a missing or unreadable one refuses the packet by name. */
      const readItem = (kernel: KernelShape, itemId: string) =>
        kernel.invoke(backlogGet, { id: itemId }).pipe(
          Effect.map(detail => ({ id: detail.item.id, title: detail.item.title })),
          Effect.mapError(
            error =>
              new SwarmRefused({
                message: `the packet names backlog item ${itemId}, which could not be read: ${describeFailure(error)}`,
                hint: 'Check the id with `mao backlog list`, or drop `itemId` from the packet: a swarm attaches to an item that exists.',
              }),
          ),
        )

      /** The work ids the packet serves, refused together when a work file holds none of them. */
      const readWork = (kernel: KernelShape, repository: string, ids: ReadonlyArray<string>) =>
        kernel.invoke(workstreamNodes, { root: repository }).pipe(
          Effect.flatMap(read => {
            const missing = ids.filter(id => !read.nodes.some(node => node.id === id))
            if (missing.length > 0)
              return Effect.fail(
                new SwarmRefused({
                  message: `no work file of ${repository} holds ${missing.join(', ')}`,
                  hint: 'Check each id (`^id` on a checklist line, `id:` in front matter): `mao workstream nodes` lists what the work files hold.',
                }),
              )
            const byId = new Map(read.nodes.map(node => [node.id, node]))
            return Effect.succeed(
              ids.flatMap(id => {
                const node = byId.get(id)
                return node === undefined ? [] : [{ id: node.id, kind: node.kind, title: node.title, path: node.path }]
              }),
            )
          }),
          Effect.mapError(error =>
            error instanceof SwarmRefused
              ? error
              : new SwarmRefused({
                  message: `the work ids could not be read in ${repository}: ${describeFailure(error)}`,
                  hint: 'Check that the workstream plugin is enabled and the repository holds `plans/`, then plan again.',
                }),
          ),
        )

      /** The landing bookmark's live tip, or the refusal that says the packet is stale or the bookmark unreadable. */
      const liveTip = (kernel: KernelShape, input: SwarmPacket) =>
        kernel.invoke(vcsLog, { root: input.repository, revset: input.landing, limit: 1 }).pipe(
          Effect.flatMap(read => {
            const head = read.revisions.at(0)
            if (head === undefined)
              return Effect.fail(
                new SwarmRefused({
                  message: `landing ${input.landing} names no revision in ${input.repository}`,
                  hint: `Create it (\`jj bookmark create ${input.landing} -r ${input.base}\`) or name the bookmark the swarm lands on.`,
                }),
              )
            if (head.conflict)
              return Effect.fail(
                new SwarmRefused({
                  message: `landing ${input.landing} is conflicted`,
                  hint: `Resolve the bookmark's conflict (\`jj bookmark set ${input.landing} -r <revision>\`), then plan again.`,
                }),
              )
            if (head.commitId !== input.base)
              return Effect.fail(
                new SwarmRefused({
                  message: `the packet is stale: landing ${input.landing} is at ${head.commitId}, not ${input.base}`,
                  hint: `Plan again against ${head.commitId} (base ${head.commitId}), or move \`${input.landing}\` back to ${input.base}: a packet planned on another tip lands on files nobody planned.`,
                }),
              )
            return Effect.succeed(head.commitId)
          }),
          Effect.mapError(error =>
            error instanceof SwarmRefused
              ? error
              : new SwarmRefused({
                  message: `landing ${input.landing} could not be read in ${input.repository}: ${describeFailure(error)}`,
                  hint: 'Check the repository path and the bookmark name, or plan again with `--repository <path> --landing <bookmark>`.',
                }),
          ),
        )

      /** The packet validated and planned, live reads included: what both `swarm.plan` and `swarm.start` answer. */
      const plan = (input: SwarmPacket) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const refusal = SwarmPlan.refusalOf(input, maxAgents)
          if (refusal !== null) return yield* refusal
          const shape = SwarmPlan.plannedOf(input)
          // The live reads come after the packet's own refusals: nothing is read for a packet that cannot run anyway.
          yield* liveTip(kernel, input)
          const item = input.itemId === undefined ? null : yield* readItem(kernel, input.itemId)
          const work = input.workItems === undefined || input.workItems.length === 0 ? [] : yield* readWork(kernel, input.repository, input.workItems)
          const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(JSON.stringify(encodeCanonical(shape.packet))))
          return {
            ...shape.packet,
            digest: hash,
            layers: [...shape.layers],
            startOrder: [...shape.startOrder],
            estimate: shape.estimate,
            item,
            work,
          }
        }).pipe(
          Effect.withSpan('swarm plan', {
            attributes: { tasks: input.tasks.length, maxAgents },
          }),
        )

      /** The start's own refusals: S2 is one layer, so a dependency or a join asks for the slices that provide them. */
      const startRefusalOf = (packet: SwarmPacket, layers: ReadonlyArray<ReadonlyArray<string>>): SwarmRefused | null => {
        if (layers.length > 1)
          return new SwarmRefused({
            message: `the packet has ${layers.length} layers; this swarm can start one layer only`,
            hint: 'Start the independent tasks now and the dependent ones once their predecessors are accepted (S3), or make the packet one layer.',
          })
        if (packet.join !== undefined)
          return new SwarmRefused({
            message: 'the packet has a join task, which runs on the assembled candidate before the landing',
            hint: 'Drop `join` for now: the join lands with the claim check at the merge (S3).',
          })
        return null
      }

      const start = (input: typeof SwarmStart.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const packet = packetOf(input)
          const planned = yield* plan(packet)
          const refused = startRefusalOf(packet, planned.layers)
          if (refused !== null) return yield* refused
          const defaultAgent = input.agent ?? executor
          const runInput: typeof SwarmRun.input.Type = {
            digest: planned.digest,
            repository: packet.repository,
            spec: packet.spec,
            executor: defaultAgent,
            tasks: packet.tasks.map(task => ({
              key: task.key,
              title: `swarm ${planned.digest.slice(0, 8)} ${task.key}`,
              text: SwarmRun.taskTextOf(packet.spec, task),
              own: [...task.own],
              agent: task.agent ?? null,
              model: task.model ?? input.model ?? null,
            })),
          }
          const startInput: MutableRunStart = { kind: SwarmRun.kind, input: runInput, runId: crypto.randomUUID() }
          if (input.threadId !== undefined) startInput.threadId = input.threadId
          const run = yield* kernel.invoke(runsStart, startInput).pipe(
            Effect.mapError(
              error =>
                new SwarmRefused({
                  message: `the swarm run could not start: ${describeFailure(error)}`,
                  hint: hintOf(error) ?? 'Check the runs plugin is loaded (`mao ops list`), and that the coordinator thread exists when `threadId` names one.',
                }),
            ),
          )
          const children = yield* kernel.invoke(runsChildren, { runId: run.runId }).pipe(
            Effect.mapError(
              error =>
                new SwarmRefused({
                  message: `the tasks the swarm started could not be read: ${describeFailure(error)}`,
                  hint: 'Read them with `runs.children` on the swarm run; if none exist, the runs plugin is not the one this swarm started under.',
                }),
            ),
          )
          const byKey = new Map(children.map(child => [child.runId, child]))
          const tasks = yield* Effect.forEach(
            packet.tasks,
            task =>
              Effect.gen(function* () {
                const child = byKey.get(SwarmRun.taskRunIdOf(run.runId, task.key))
                const workspace = child === undefined || child.threadId === null ? null : yield* readWorkspace(kernel, child.threadId)
                return {
                  key: task.key,
                  threadId: child?.threadId ?? '',
                  runId: child?.runId ?? SwarmRun.taskRunIdOf(run.runId, task.key),
                  workspace: workspace?.path ?? null,
                  base: workspace?.base ?? null,
                }
              }),
            { concurrency: 2 },
          )
          return {
            runId: run.runId,
            digest: planned.digest,
            layers: planned.layers,
            startOrder: planned.startOrder,
            tasks,
            note:
              `${tasks.length === 1 ? '1 task' : `${tasks.length} tasks`} started, each in its own workspace off ${packet.base.slice(0, 12)}; ` +
              'read them with swarm.status. Nothing lands in this slice: the claim check at the merge and the landing land in S3.',
          }
        }).pipe(Effect.withSpan('swarm start', { attributes: { tasks: input.tasks.length } }))

      /** A task's workspace, or null when it has none (or the workspace plugin is not loaded): the status degrades. */
      const readWorkspace = (kernel: KernelShape, thread: string) =>
        Effect.option(kernel.invoke(workspacesGet, { thread })).pipe(
          Effect.map(option => Option.getOrNull(option)),
          Effect.catch(() => Effect.succeed(null)),
        )

      /** The paths a task actually changed against its input revision, exactly (a rename keeps both endpoints). */
      const readChangedPaths = (kernel: KernelShape, thread: string) =>
        Effect.option(kernel.invoke(workspacesPaths, { thread })).pipe(
          Effect.map(option => Option.map(option, read => read.paths).pipe(Option.getOrElse(() => []))),
          Effect.catch(() => Effect.succeed([])),
        )

      const readUsageOf = (kernel: KernelShape, thread: string) =>
        Effect.option(kernel.invoke(usageReport, { groupBy: 'thread', thread })).pipe(
          Effect.map(option =>
            Option.flatMap(option, report =>
              Option.fromUndefinedOr(report.groups.find(group => group.key === thread) ?? (report.groups.length === 1 ? report.groups[0] : undefined)),
            ),
          ),
          Effect.map(option =>
            Option.match(option, {
              onNone: () => null,
              onSome: group => ({
                calls: group.calls,
                inputTokens: group.inputTokens,
                outputTokens: group.outputTokens,
                cachedTokens: group.cachedTokens,
                cacheWriteTokens: group.cacheWriteTokens,
                costMicros: group.costMicros,
              }),
            }),
          ),
          Effect.catch(() => Effect.succeed(null)),
        )

      /** The thread's first model call: the request a cross-child cache hit is proven on. */
      const readFirstCall = (kernel: KernelShape, thread: string) =>
        Effect.option(kernel.invoke(usageRequests, { thread, limit: 200 })).pipe(
          Effect.map(option => Option.flatMap(option, page => Option.fromUndefinedOr(oldestOf(page.requests)))),
          Effect.map(option =>
            Option.match(option, {
              onNone: () => null,
              onSome: entry => ({ cachedTokens: entry.cachedTokens, inputTokens: entry.inputTokens, at: entry.at }),
            }),
          ),
          Effect.catch(() => Effect.succeed(null)),
        )

      /** The frozen prefix `agent.context` reports: system prompt plus tools, the part equal hashes attest. */
      const readPrefix = (kernel: KernelShape, thread: string) =>
        Effect.option(kernel.invoke(agentContext, { threadId: thread })).pipe(
          Effect.map(option => Option.map(option, report => ({ hash: report.prefix.hash, tokens: report.prefix.tokens }))),
          Effect.map(option => Option.getOrNull(option)),
          Effect.catch(() => Effect.succeed(null)),
        )

      /** The peak number of tasks whose recorded run lifetimes overlapped: what actually ran at once. */
      const peakOf = (intervals: ReadonlyArray<{ readonly start: number; readonly end: number }>): number => {
        const events = intervals.flatMap(interval => [
          { at: interval.start, delta: 1 },
          { at: interval.end, delta: -1 },
        ])
        events.sort((left, right) => left.at - right.at || left.delta - right.delta)
        let running = 0
        let peak = 0
        for (const event of events) {
          running += event.delta
          peak = Math.max(peak, running)
        }
        return peak
      }

      const status = (input: typeof SwarmStatusQuery.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const detail = yield* kernel.invoke(runsGet, { runId: input.runId }).pipe(
            Effect.mapError(
              error =>
                new SwarmRefused({
                  message: `swarm run ${input.runId} could not be read: ${describeFailure(error)}`,
                  hint: 'List runs with `mao runs list`, or pass the run id `swarm.start` answered.',
                }),
            ),
          )
          if (detail.kind !== SwarmRun.kind)
            return yield* new SwarmRefused({
              message: `run ${input.runId} is a ${detail.kind} run, not a swarm`,
              hint: 'Pass the `swarm.run` run id `swarm.start` answered; `mao runs list --kind swarm.run` lists them.',
            })
          const runInput = Option.getOrNull(decodeRunInput(detail.input))
          if (runInput === null)
            return yield* new SwarmRefused({
              message: `run ${input.runId} has an unreadable input`,
              hint: 'Start the swarm again with `mao swarm start`: a run whose input cannot be read holds no tasks to read.',
            })
          const keys = runInput.tasks.map(task => task.key)
          const layers = keys.length === 0 ? [] : [keys]
          const startOrder = [...keys]
          const children = yield* kernel.invoke(runsChildren, { runId: input.runId }).pipe(Effect.orElseSucceed(() => []))
          const byRun = new Map(children.map(child => [child.runId, child]))
          const tasks: ReadonlyArray<SwarmTaskState> = yield* Effect.forEach(
            runInput.tasks,
            task =>
              Effect.gen(function* () {
                const runId = SwarmRun.taskRunIdOf(input.runId, task.key)
                const child = byRun.get(runId)
                const thread = child?.threadId ?? null
                const run = child === undefined ? null : Option.getOrNull(yield* Effect.option(kernel.invoke(runsGet, { runId })))
                const own = task.own
                const changed = thread === null ? [] : yield* readChangedPaths(kernel, thread)
                const escaped = changed.flatMap(change => {
                  const paths = change.previousPath === null ? [change.path] : [change.path, change.previousPath]
                  return paths.filter(path => !own.includes(path))
                })
                const workspace = thread === null ? null : yield* readWorkspace(kernel, thread)
                const [usage, prefix, firstCall] =
                  thread === null
                    ? [null, null, null]
                    : yield* Effect.all([readUsageOf(kernel, thread), readPrefix(kernel, thread), readFirstCall(kernel, thread)], { concurrency: 3 })
                const state = run?.state ?? (child === undefined ? 'missing' : 'unknown')
                return {
                  key: task.key,
                  own,
                  threadId: thread,
                  runId: child?.runId ?? null,
                  state,
                  attempt: 1,
                  workspace: workspace?.path ?? null,
                  base: workspace?.base ?? null,
                  changedPaths: changed.map(change => ({ path: change.path, previousPath: change.previousPath, status: change.status })),
                  escaped,
                  usage,
                  prefix,
                  firstCall,
                } satisfies SwarmTaskState
              }),
            { concurrency: 3 },
          )
          const prefixes = tasks.flatMap(task => (task.prefix === null ? [] : [task.prefix]))
          const hashes = [...new Set(prefixes.map(prefix => prefix.hash))]
          const second = tasks[1]
          const atLeast = (prefixes[0]?.tokens ?? 0) + SwarmPlan.tokensOf(runInput.spec)
          const secondCall =
            second === undefined || second.firstCall === null || second.prefix === null
              ? null
              : (() => {
                  const cachedShare =
                    second.firstCall.inputTokens === 0 ? 0 : Math.round((second.firstCall.cachedTokens / second.firstCall.inputTokens) * 1000) / 1000
                  return {
                    key: second.key,
                    cachedTokens: second.firstCall.cachedTokens,
                    inputTokens: second.firstCall.inputTokens,
                    cachedShare,
                    passes: hashes.length === 1 && cachedShare >= prefixShareThreshold,
                  }
                })()
          const intervals = children.flatMap(child => (child === undefined ? [] : [{ start: child.createdAt, end: child.updatedAt }]))
          const running = tasks.filter(task => task.state === 'running' || task.state === 'queued' || task.state === 'waiting').length
          return {
            runId: input.runId,
            state: detail.state,
            digest: runInput.digest,
            layers,
            startOrder,
            tasks,
            prefixProof:
              prefixes.length < 2
                ? null
                : {
                    shared: hashes.length === 1,
                    hashes,
                    atLeast,
                    secondCall,
                  },
            concurrency: { running, peak: peakOf(intervals) },
            landing: null,
          }
        }).pipe(Effect.withSpan('swarm status', { attributes: { runId: input.runId } }))

      return [
        contribute(swarmPlan).impl({ name: 'packet', strength: 'default', run: plan }),
        contribute(SwarmStart).impl({ name: 'swarm', strength: 'default', run: start }),
        contribute(SwarmStatusQuery).impl({ name: 'swarm', strength: 'default', run: status }),
        ...runKind({
          kind: SwarmRun.kind,
          description:
            'One swarm: its tasks fanned out once, each in its own thread and workspace, each journaled as a child run of this run and awaited here. Starts nothing else and lands nothing.',
          startOperation: SwarmStart.id,
          input: SwarmRun.input,
          output: SwarmRun.output,
          run: input => SwarmRun.run(stagger, input),
        }),
        firstModelResponse(stagger),
        whenLoaded(exposures),
      ]
    }),
  })
