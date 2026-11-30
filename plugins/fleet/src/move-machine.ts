import { type MoveItem, type MovePhase, type MoveRecord, type MoveStage } from './contracts.ts'

/**
 * The move itself, as data: where one workspace sits (`<workerId>@<generation>`), which stage an item reached, and what a
 * cancel is allowed to undo. Everything here is pure, so the coordinator's Effect wiring stays readable and the rules a
 * crash depends on are testable without one.
 */

/** The placement of a worker's first generation. */
const epochOf = (workerId: string, generation: number) => `${workerId}@${generation}`

/** The generation inside an epoch, or undefined when the value is not one. */
const generationOf = (epoch: string | undefined) => {
  if (epoch === undefined) return undefined
  const at = epoch.lastIndexOf('@')
  if (at <= 0) return undefined
  const generation = Number(epoch.slice(at + 1))
  return Number.isInteger(generation) && generation > 0 ? generation : undefined
}

/** The epoch a moved workspace takes on the target: one generation past the one it had. */
const nextEpoch = (current: string | undefined, target: string) => epochOf(target, (generationOf(current) ?? 0) + 1)

/** Where a workspace sits before anything is committed: the source's first generation. */
const initialEpoch = (source: string, current: string | undefined) => current ?? epochOf(source, 1)

const finalStages: ReadonlyArray<MoveStage> = ['committed', 'resumed']

/** An item past the placement commit: the source may never be given this workspace back. */
const pastCommit = (item: MoveItem) => item.toEpoch !== null && finalStages.includes(item.stage)

/** Applies one change to one item, leaving the rest of the record alone. */
const withItem = (record: MoveRecord, workspace: string, change: (item: MoveItem) => MoveItem): MoveRecord => ({
  ...record,
  items: record.items.map(item => (item.workspace === workspace ? change(item) : item)),
})

/** Moves one item to a stage, recording why when a stage is a resting place rather than progress. */
const atStage = (
  record: MoveRecord,
  workspace: string,
  stage: MoveStage,
  extra: {
    readonly toEpoch?: string | null
    readonly pendingEpoch?: string | null
    readonly checkpointRef?: string | null
    readonly reason?: string | null
  } = {},
): MoveRecord =>
  withItem(record, workspace, item => ({
    ...item,
    stage,
    toEpoch: extra.toEpoch === undefined ? item.toEpoch : extra.toEpoch,
    pendingEpoch: extra.pendingEpoch === undefined ? item.pendingEpoch : extra.pendingEpoch,
    checkpointRef: extra.checkpointRef === undefined ? item.checkpointRef : extra.checkpointRef,
    reason: extra.reason ?? null,
  }))

/** The phase a record's items imply, ignoring an explicit cancellation. A blocked item always wins. */
const phaseFor = (record: MoveRecord): MovePhase => {
  if (record.items.some(item => item.stage === 'blocked')) return 'blocked'
  if (record.target === null) return record.items.every(item => item.stage !== 'requested') ? 'drained' : 'active'
  return record.items.every(item => item.stage === 'resumed') ? 'moved' : 'active'
}

/** Whether the machine may be stopped: nothing runs on the source and no item is blocked. Never claimed for a block. */
const safeToStopFor = (record: MoveRecord, outstanding: number) =>
  outstanding === 0 && record.items.every(item => item.stage !== 'blocked') && (record.phase === 'moved' || record.phase === 'drained')

/**
 * Finishes a record after a stage: the phase its items imply (or a keep), the cordon it holds, and whether the machine is
 * safe to stop. `outstanding` is read from the coordinator at the same moment.
 */
const settle = (record: MoveRecord, input: { readonly outstanding: number; readonly now: number; readonly reason?: string | null }): MoveRecord => {
  const phase = record.phase === 'cancelled' ? 'cancelled' : phaseFor(record)
  const settled: MoveRecord = { ...record, phase, updatedAt: input.now, reason: input.reason ?? record.reason }
  return { ...settled, safeToStop: safeToStopFor(settled, input.outstanding) }
}

/**
 * A cancel, and what it may undo. Before the placement commit nothing is committed anywhere, so the source keeps its
 * workspaces and is uncordoned. After it, the committed target keeps them: a late cancel stops the drain's remaining
 * items and leaves the source fenced, never given a workspace the ledger already placed elsewhere.
 */
const cancelMove = (record: MoveRecord, now: number): { readonly record: MoveRecord; readonly afterCommit: boolean } => {
  const afterCommit = record.items.some(pastCommit)
  const reason = afterCommit
    ? `the cancel came after the placement commit: ${record.target ?? 'the target'} keeps the moved workspaces and ${record.source} stays fenced until you uncordon it`
    : `the cancel came before the placement commit: ${record.source} keeps its workspaces and takes new work again`
  return { record: { ...record, phase: 'cancelled', reason, updatedAt: now, safeToStop: false }, afterCommit }
}

/** A retry of one blocked item: the same drain, a new bounded attempt, and only while nothing was committed for it. */
const retryItem = (record: MoveRecord, workspace: string, now: number): MoveRecord | undefined => {
  const item = record.items.find(candidate => candidate.workspace === workspace)
  if (item === undefined || item.stage !== 'blocked' || item.toEpoch !== null) return undefined
  return {
    ...withItem(record, workspace, current => ({
      ...current,
      stage: 'requested' as const,
      pendingEpoch: null,
      reason: null,
      attempts: current.attempts + 1,
    })),
    phase: 'active',
    reason: null,
    updatedAt: now,
    safeToStop: false,
  }
}

/**
 * The stage rules, in one place: the coordinator drives them and the tests read them as data. Pure by construction, so a
 * crash rule (what a cancel may undo, which epoch a grant comes from) is provable without a worker or a clock.
 */
export const MoveMachine = {
  epochOf,
  generationOf,
  nextEpoch,
  initialEpoch,
  pastCommit,
  withItem,
  atStage,
  phaseFor,
  safeToStopFor,
  settle,
  cancelMove,
  retryItem,
} as const
