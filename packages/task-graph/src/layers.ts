/**
 * The dependency shape a packet of parallel work obeys, written once: unique ids, dependencies that name a node of the
 * same packet, no cycle, and the layers a DAG runs in. A workflow's steps, a swarm's tasks and anything else that fans
 * out over a graph call this instead of deriving the rules again (owner rule 15; D12 of plans/work/swarm.md).
 *
 * The refusals are data, not sentences: each caller words the message and the recovery its own users read.
 */

/** One node of a DAG: an id and the nodes that have to finish before it starts. */
export interface DagNode {
  readonly id: string
  readonly dependsOn?: ReadonlyArray<string> | undefined
}

/** Why a set of nodes is not a runnable DAG. */
export type DagRefusal =
  | { readonly _tag: 'DuplicateId'; readonly id: string }
  | { readonly _tag: 'UnknownDependency'; readonly id: string; readonly dependency: string }
  | { readonly _tag: 'Cycle'; readonly path: ReadonlyArray<string> }

/** The DAG rules both a workflow's steps and a swarm's tasks plan with. */
export class DagLayers {
  /** The dependencies of a node, as an empty list when it waits for nothing. */
  static readonly dependenciesOf = (node: DagNode): ReadonlyArray<string> => node.dependsOn ?? []

  /**
   * The shape problem no layer computation can fix: two nodes with one id, or a node waiting for one that is not here.
   * Checked before a cycle so a packet with both names the typo first.
   */
  static readonly shapeRefusalOf = (nodes: ReadonlyArray<DagNode>): DagRefusal | undefined => {
    const byId = new Set<string>()
    for (const node of nodes) {
      if (byId.has(node.id)) return { _tag: 'DuplicateId', id: node.id }
      byId.add(node.id)
    }
    for (const node of nodes)
      for (const dependency of DagLayers.dependenciesOf(node)) {
        if (!byId.has(dependency)) return { _tag: 'UnknownDependency', id: node.id, dependency }
      }
    return undefined
  }

  /**
   * One cycle a set of nodes still holds, as `a → b → a`: from the first node left, follow the first dependency that is
   * one of the nodes until one repeats. Undefined when every node can still finish.
   */
  static readonly cycleRefusalOf = (nodes: ReadonlyArray<DagNode>): DagRefusal | undefined => {
    const byId = new Map(nodes.map(node => [node.id, node]))
    const walked: Array<string> = []
    const seen = new Map<string, number>()
    let current = nodes.at(0)?.id
    while (current !== undefined) {
      const repeated = seen.get(current)
      if (repeated !== undefined) return { _tag: 'Cycle', path: [...walked.slice(repeated), current] }
      seen.set(current, walked.length)
      walked.push(current)
      const node = byId.get(current)
      current = node === undefined ? undefined : DagLayers.dependenciesOf(node).find(dependency => byId.has(dependency))
    }
    return undefined
  }

  /**
   * The nodes as layers: a node is ready when every node it dependsOn sits in an earlier layer. Call it once the shape
   * and the cycle are clear, so the loop always makes progress.
   */
  static readonly layersOf = <T extends DagNode>(nodes: ReadonlyArray<T>): ReadonlyArray<ReadonlyArray<T>> => {
    const layers: Array<ReadonlyArray<T>> = []
    const finished = new Set<string>()
    let remaining: ReadonlyArray<T> = nodes
    while (remaining.length > 0) {
      const ready = remaining.filter(node => DagLayers.dependenciesOf(node).every(dependency => finished.has(dependency)))
      if (ready.length === 0) return layers
      for (const node of ready) finished.add(node.id)
      remaining = remaining.filter(node => !finished.has(node.id))
      layers.push(ready)
    }
    return layers
  }

  /** The whole DAG, planned: the shape, the cycle, then the layers, in the order a caller can fix them. */
  static readonly planLayersOf = <T extends DagNode>(
    nodes: ReadonlyArray<T>,
  ): { readonly _tag: 'Layers'; readonly layers: ReadonlyArray<ReadonlyArray<T>> } | { readonly _tag: 'Refused'; readonly refusal: DagRefusal } => {
    const refusal = DagLayers.shapeRefusalOf(nodes) ?? DagLayers.cycleRefusalOf(nodes)
    if (refusal !== undefined) return { _tag: 'Refused', refusal }
    return { _tag: 'Layers', layers: DagLayers.layersOf(nodes) }
  }
}
