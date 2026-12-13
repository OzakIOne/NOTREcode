/* oxlint-disable antislop/no-export-bag -- one view-model seam: the Operations island, its scenes and its tests share the row schemas, the grouping and the lanes, and a namespace class would only add a level between the island and its pure reads. */
import { Schema } from 'effect'

/**
 * What the Operations panel lists and draws, decided apart from how it draws (`ui/operations.ts`): the registry grouped
 * like an API reference (Swagger UI, Stripe's API docs: one section per namespace, a kind filter, Extended / Unresolved,
 * a search over id and description), and one plan as lanes like the GitHub Actions run graph (phases as columns, the
 * winning implementation marked, shadowed and skipped contributions kept with why).
 *
 * The schemas read the runtime's `operations.list` and `operations.explain` answers: the panel calls them by id, so it
 * decodes only the fields it draws.
 */

export const OperationRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  description: Schema.String,
  implementedBy: Schema.NullOr(Schema.String),
  contributions: Schema.Int,
  direct: Schema.Boolean,
  unresolved: Schema.NullOr(Schema.String),
  /** A seam one plugin provides for another: with no provider enabled it is unprovided, never unresolved. */
  seam: Schema.optionalKey(Schema.Boolean),
})
export type OperationRow = typeof OperationRow.Type

export const OperationsListing = Schema.Struct({ operations: Schema.Array(OperationRow) })

const PlanStep = Schema.Struct({
  contribution: Schema.String,
  plugin: Schema.String,
  phase: Schema.String,
  placedBy: Schema.Array(Schema.String),
})

export const OperationPlan = Schema.Struct({
  operationId: Schema.String,
  generation: Schema.Number,
  direct: Schema.Boolean,
  steps: Schema.Array(PlanStep),
  impl: Schema.Struct({
    winner: Schema.String,
    shadowed: Schema.Array(Schema.Struct({ contribution: Schema.String, lostBecause: Schema.String })),
  }),
  skipped: Schema.Array(Schema.Struct({ contribution: Schema.String, why: Schema.String })),
})
export type OperationPlan = typeof OperationPlan.Type

export const kindFilters = ['', 'query', 'mutation', 'stream', 'subscription'] as const
type KindFilter = (typeof kindFilters)[number]
export const onlyFilters = ['', 'extended', 'unresolved'] as const
type OnlyFilter = (typeof onlyFilters)[number]

export interface Filters {
  readonly query: string
  readonly kind: KindFilter
  readonly only: OnlyFilter
}

const cutAt = (id: string, separator: string) => {
  const cut = id.indexOf(separator)
  return cut < 0 ? { head: id, tail: id } : { head: id.slice(0, cut), tail: id.slice(cut + 1) }
}

/** `extended`: a plugin decorates, guards or observes it (its plan is more than its implementation). */
export const extended = (row: OperationRow): boolean => !row.direct && row.contributions > 1

/**
 * `unprovided`: a seam (an operation one plugin provides for another, never for a person) whose provider is not enabled.
 * No caller fails because of it: the caller's plugin-facing operation answers instead, and this half has no plan yet.
 */
export const unprovided = (row: OperationRow): boolean => row.seam === true && row.implementedBy === null

/** Only an operation a caller can actually hit and fail is unresolved; an unprovided seam is not an error. */
const unresolved = (row: OperationRow): boolean => row.unresolved !== null && !unprovided(row)

const keeps = (row: OperationRow, filters: Filters): boolean => {
  if (filters.kind !== '' && row.kind !== filters.kind) return false
  if (filters.only === 'extended' && !extended(row)) return false
  if (filters.only === 'unresolved' && !unresolved(row)) return false
  const query = filters.query.trim().toLowerCase()
  return query === '' || row.id.toLowerCase().includes(query) || row.description.toLowerCase().includes(query)
}

export interface NamedRow extends OperationRow {
  readonly name: string
}

export interface OperationGroup {
  readonly namespace: string
  readonly rows: ReadonlyArray<NamedRow>
}

/** Swagger UI's tag sections: one group per namespace, alphabetical, its operations alphabetical by name. */
export const group = (rows: ReadonlyArray<OperationRow>, filters: Filters): ReadonlyArray<OperationGroup> => {
  const groups = new Map<string, Array<NamedRow>>()
  for (const row of rows) {
    if (!keeps(row, filters)) continue
    const parts = cutAt(row.id, '.')
    const list = groups.get(parts.head) ?? []
    list.push({ ...row, name: parts.tail })
    groups.set(parts.head, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([namespace, list]) => ({ namespace, rows: list.sort((a, b) => a.name.localeCompare(b.name)) }))
}

export const counts = (rows: ReadonlyArray<OperationRow>) => ({
  all: rows.length,
  query: rows.filter(row => row.kind === 'query').length,
  mutation: rows.filter(row => row.kind === 'mutation').length,
  stream: rows.filter(row => row.kind === 'stream').length,
  subscription: rows.filter(row => row.kind === 'subscription').length,
  extended: rows.filter(extended).length,
  unresolved: rows.filter(unresolved).length,
})

/** The phases in the order a call runs them; the role is the lane's tooltip. */
const phases = [
  { phase: 'admit', role: 'Guards: any of them may refuse the call' },
  { phase: 'prepare', role: 'Rewrite the input, in order' },
  { phase: 'around', role: 'Wrap the implementation, outermost first' },
  { phase: 'impl', role: 'One implementation runs: the winner' },
  { phase: 'finalize', role: 'Rewrite the result, in order' },
  { phase: 'observe', role: 'Watch the call; change nothing' },
] as const

const unordered = 'unordered: '

type NodeState = 'runs' | 'wins' | 'shadowed' | 'skipped'

export interface GraphNode {
  readonly contribution: string
  readonly plugin: string
  readonly name: string
  readonly index: number | null
  readonly reason: string
  readonly state: NodeState
}

export interface GraphLane {
  readonly phase: string
  readonly role: string
  readonly note: string
  readonly nodes: ReadonlyArray<GraphNode>
}

const node = (options: {
  readonly contribution: string
  readonly plugin?: string
  readonly index?: number | null
  readonly reason: string
  readonly state: NodeState
}): GraphNode => {
  const parts = cutAt(options.contribution, '/')
  return {
    contribution: options.contribution,
    plugin: options.plugin ?? parts.head,
    name: parts.tail,
    index: options.index ?? null,
    reason: options.reason,
    state: options.state,
  }
}

/**
 * The plan as lanes: one per phase with contributions, in call order (a phase this build does not know goes after them),
 * then `skipped`. A guard lane is a set: its shared "unordered: …" placement becomes the lane's note and its nodes carry
 * no number. The implementation lane holds the winner, then the shadowed ones with why they lost.
 */
export const lanes = (plan: OperationPlan): ReadonlyArray<GraphLane> => {
  const byPhase = new Map<string, Array<OperationPlan['steps'][number]>>(phases.map(each => [each.phase, []]))
  for (const step of plan.steps) byPhase.set(step.phase, [...(byPhase.get(step.phase) ?? []), step])
  const drawn: Array<GraphLane> = []
  for (const [phase, steps] of byPhase) {
    const role = phases.find(each => each.phase === phase)?.role ?? ''
    const shared = steps.flatMap(step => step.placedBy).find(reason => reason.startsWith(unordered))
    const nodes = steps.map((step, position) => {
      const winner = phase === 'impl' && step.contribution === plan.impl.winner
      return node({
        contribution: step.contribution,
        plugin: step.plugin,
        index: shared === undefined && !winner ? position + 1 : null,
        reason: step.placedBy.filter(each => !each.startsWith(unordered) && !(winner && each === 'winner')).join(', '),
        state: winner ? 'wins' : 'runs',
      })
    })
    const shadowed =
      phase === 'impl' ? plan.impl.shadowed.map(lost => node({ contribution: lost.contribution, reason: lost.lostBecause, state: 'shadowed' })) : []
    const all = [...nodes, ...shadowed]
    if (all.length > 0) drawn.push({ phase, role, note: shared === undefined ? '' : shared.slice(unordered.length), nodes: all })
  }
  if (plan.skipped.length === 0) return drawn
  return [
    ...drawn,
    {
      phase: 'skipped',
      role: 'Not in this call’s plan, with the reason',
      note: '',
      nodes: plan.skipped.map(skipped => node({ contribution: skipped.contribution, reason: skipped.why, state: 'skipped' })),
    },
  ]
}
