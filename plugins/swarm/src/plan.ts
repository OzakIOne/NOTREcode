import { type DagNode, DagLayers, PathClaims } from '@maocode/task-graph'
import { SwarmPacketRecord, type SwarmEstimate, type SwarmPacket, SwarmRefused, maxSwarmAgents } from './contracts.ts'

/**
 * The packet as a plan, without I/O: the refusals a packet can be refused for on its own bytes, the canonical packet the
 * digest covers, the layers and the start order, and a token estimate. The live reads (the landing's tip, the backlog
 * item, the work ids) belong to the plugin, so this stays one pure class a test can call.
 */

/** The words a claim refusal uses: a task, and the join as one more task key. */
const taskNouns = { one: 'task', many: 'tasks' } as const

const refused = (message: string, hint: string) => new SwarmRefused({ message, hint })

/** A packet's own recomputed solution: the canonical packet, its layers, and the estimate. */
interface SwarmShape {
  readonly packet: SwarmPacketRecord
  readonly layers: ReadonlyArray<ReadonlyArray<string>>
  readonly startOrder: ReadonlyArray<string>
  readonly estimate: SwarmEstimate
}

/** The packet's own rules, before any repository read. */
export class SwarmPlan {
  /** A token estimate over a string: four characters to a token, the arithmetic `evals` uses; no model is called. */
  static readonly tokensOf = (text: string): number => Math.ceil(text.length / 4)

  /** The tasks as the shared DAG planner reads them: a task's `key` is its node id there. */
  static readonly dagNodesOf = (packet: SwarmPacket): ReadonlyArray<DagNode> =>
    packet.tasks.map(task => (task.dependsOn === undefined ? { id: task.key } : { id: task.key, dependsOn: task.dependsOn }))

  /** The canonical packet: every optional field resolved and every set in a stable order, ready to be digested. */
  static readonly canonicalPacketOf = (packet: SwarmPacket): SwarmPacketRecord => ({
    version: packet.version,
    repository: packet.repository,
    landing: packet.landing,
    base: packet.base,
    spec: packet.spec,
    tasks: packet.tasks.map(task => ({
      key: task.key,
      prompt: task.prompt,
      own: [...task.own].sort(),
      dependsOn: [...(task.dependsOn ?? [])].sort(),
      agent: task.agent ?? null,
      model: task.model ?? null,
    })),
    join: packet.join === undefined ? null : { prompt: packet.join.prompt, own: [...(packet.join.own ?? [])].sort() },
    itemId: packet.itemId ?? null,
    workItems: [...(packet.workItems ?? [])].sort(),
  })

  /**
   * Everything the packet can be refused for without reading the repository, in the order a planner can fix it: the task
   * cap, the DAG shape (unique keys, known dependencies, no cycle), the tasks' exact and disjoint claims, then the join's.
   */
  static readonly refusalOf = (packet: SwarmPacket, maxAgents: number): SwarmRefused | null => {
    if (packet.tasks.length > maxAgents)
      return refused(
        `the packet holds ${packet.tasks.length} tasks; this installation plans at most ${maxAgents}`,
        maxAgents < maxSwarmAgents
          ? `Split the packet, or raise \`plugins.builtin.swarm.config.maxAgents\` up to the ceiling of ${maxSwarmAgents} tasks.`
          : `A swarm is capped at ${maxSwarmAgents} tasks: split the packet into two swarms of ${maxSwarmAgents} or fewer.`,
      )
    const planned = DagLayers.planLayersOf(SwarmPlan.dagNodesOf(packet))
    if (planned._tag === 'Refused') {
      switch (planned.refusal._tag) {
        case 'DuplicateId':
          return refused(`two tasks share the key ${planned.refusal.id}`, 'Give every task its own key: dependsOn and swarm.status name it.')
        case 'UnknownDependency':
          return refused(
            `task ${planned.refusal.id} depends on ${planned.refusal.dependency}, which is not a task of this packet`,
            `Name a task key from tasks, or drop ${planned.refusal.dependency} from ${planned.refusal.id}’s dependsOn.`,
          )
        case 'Cycle':
          return refused(
            `swarm tasks form a cycle: ${planned.refusal.path.join(' → ')}`,
            'Remove one dependsOn, so every task can start once the tasks it waits for are accepted.',
          )
      }
    }
    const claims = PathClaims.refusalOf(packet.tasks)
    if (claims !== null) return new SwarmRefused(PathClaims.describe(claims, taskNouns))
    const join = packet.join
    if (join !== undefined && (join.own ?? []).length > 0) {
      const joinClaim = PathClaims.refusalOf([{ key: 'join', own: join.own ?? [] }])
      if (joinClaim !== null) return new SwarmRefused(PathClaims.describe(joinClaim, taskNouns))
    }
    return null
  }

  /** The packet planned, once `refusalOf` returned null: the canonical packet, the layers, the start order and the estimate. */
  static readonly plannedOf = (packet: SwarmPacket): SwarmShape => {
    const canonical = SwarmPlan.canonicalPacketOf(packet)
    const layers = DagLayers.layersOf(SwarmPlan.dagNodesOf(packet)).map(layer => layer.map(node => node.id))
    const startOrder = [...layers.flat(), ...(canonical.join === null ? [] : ['join'])]
    const prefixTokens = SwarmPlan.tokensOf(canonical.spec)
    const tasks = canonical.tasks.map(task => ({ key: task.key, tokens: SwarmPlan.tokensOf(`task ${task.key}: ${task.prompt}`) }))
    const joinTokens = canonical.join === null ? 0 : SwarmPlan.tokensOf(`join: ${canonical.join.prompt}`)
    const first = tasks.at(0)?.tokens ?? 0
    return {
      packet: canonical,
      layers,
      startOrder,
      estimate: {
        prefixTokens,
        tasks,
        joinTokens,
        firstCallInputTokens: prefixTokens + first,
        totalInputTokens: tasks.length * prefixTokens + tasks.reduce((sum, task) => sum + task.tokens, 0) + joinTokens,
      },
    }
  }
}
