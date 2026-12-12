import { contribute, type Contribution, type Kernel } from '@notrecode/kernel'
import { Effect } from 'effect'
import {
  type BackendApplyInput,
  type BackendSync,
  type Projection,
  type RecapItem,
  WorkBackend,
  WorkstreamFailure,
  workstreamBackendApply,
  workstreamBackends,
} from './contracts.ts'
import type { WorkFile, WorkId } from './markdown.ts'

/**
 * The tracker seam (plans/work/workstream-backends.md B1, WH28): the work files stay the one source of truth and a tracker
 * is a projection of them with per-field ownership. `defineWorkBackend` registers one; the core never names GitHub Issues
 * or Linear, so several backends project the same node and a third one costs a plugin.
 */

/** What a projection compares of one file: an edited title, an item's words or a box is a change the tracker must see. */
const signatureOf = (file: WorkFile) => JSON.stringify([file.title, file.items.map(item => [item.id, item.text, item.checked])])

/** The node that holds an item: its plan when the recap names one, else the work file whose checklist carries the id. */
const nodeOf = (item: RecapItem, files: ReadonlyArray<WorkFile>, fallback: ReadonlyArray<WorkFile>): WorkId | undefined => {
  if (item.plan !== null) return item.plan
  const holder = (candidates: ReadonlyArray<WorkFile>) => candidates.find(file => file.items.some(each => each.id === item.id))?.id
  return holder(files) ?? holder(fallback)
}

/** A node's status folded from its items: a landed revert wins, then every item done, then some. */
const statusOf = (checked: ReadonlyArray<boolean>, reverted: boolean): typeof Projection.Type.status => {
  if (reverted) return 'reverted'
  const done = checked.filter(Boolean).length
  if (done === 0) return 'open'
  return done === checked.length ? 'done' : 'partial'
}

/**
 * One Projection per work node the window `from..to` changed (WH28): a plan, phase or workstream file whose title or
 * checklist moved between the two tips, or that holds an item a landed trailer advanced. The tracker object is the node,
 * its task list the node's items, and the status folds their states, so a half-done plan reads `partial` rather than
 * `open`. A node deleted at `to` is left out: its tombstone comes with the projection diff (B3), which keeps the hashes.
 */
export const projectionsOf = (input: {
  readonly from: ReadonlyArray<WorkFile>
  readonly to: ReadonlyArray<WorkFile>
  readonly changed: ReadonlyArray<RecapItem>
}): ReadonlyArray<Projection> => {
  const before = new Map(input.from.map(file => [file.path, file]))
  const stateOf = new Map(input.changed.map(item => [item.id, item.state]))
  const nodes = new Set<WorkId>()
  for (const file of input.to) {
    const previous = before.get(file.path)
    if (previous === undefined || signatureOf(previous) !== signatureOf(file)) nodes.add(file.id)
  }
  for (const item of input.changed) {
    const node = nodeOf(item, input.to, input.from)
    if (node !== undefined) nodes.add(node)
  }
  const files = input.to.filter(file => nodes.has(file.id)).toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return files.map(file => {
    const items = file.items.flatMap(item => (item.id === null ? [] : [{ item, id: item.id, state: stateOf.get(item.id) }]))
    const checklist = items.map(({ item, id, state }) => ({ id, text: item.text, checked: state === undefined ? item.checked : state === 'done' }))
    return {
      nodeId: file.id,
      title: file.title,
      checklist,
      status: statusOf(
        checklist.map(item => item.checked),
        items.some(({ state }) => state === 'reverted'),
      ),
    }
  })
}

/**
 * Registers a tracker backend: put the result in its plugin's setup. `workstream.backends` lists the descriptor, and
 * `workstream.sync` hands the window's projections to `run`; the backend writes only when it gets `dryRun: false`, which
 * only a sync a person asked for sends.
 */
export const defineWorkBackend = (definition: {
  readonly backend: WorkBackend
  readonly run: (input: BackendApplyInput) => Effect.Effect<BackendSync, WorkstreamFailure, Kernel>
}): ReadonlyArray<Contribution> => [
  contribute(workstreamBackends).finalize({
    name: definition.backend.id,
    map: backends => Effect.succeed([...backends.filter(each => each.id !== definition.backend.id), definition.backend]),
  }),
  contribute(workstreamBackendApply).impl({
    name: definition.backend.id,
    match: { keys: [definition.backend.id] },
    run: definition.run,
  }),
]
