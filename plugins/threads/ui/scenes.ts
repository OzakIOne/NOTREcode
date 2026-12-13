import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { ArchiveHold } from '../src/contracts.ts'

/**
 * The Archive holds panel (`plugins/threads/src/ui/holds.ts`): no hold on the thread, the read in flight, a read that
 * failed, and three plugins holding one thread, on a desktop and on a phone. The panel reads its thread from the island's
 * `threadId` param; the viewer answers with one thread (`t1`). `threads-holds-loading` declares no fixture on purpose:
 * its read never settles.
 */

const holds: ReadonlyArray<ArchiveHold> = [
  { by: 'goals', reason: 'An open goal: Ship the release notes (round 2 of 5).', hint: 'Finish or close the goal: notre goals close <id>.' },
  { by: 'agent-loop', reason: 'The last turn failed: the model provider timed out.', hint: 'Retry the turn, or archive the thread by hand.' },
  {
    by: 'workspace-jj',
    reason: 'Two revisions are not landed: feat(holds): a panel per thread, and its test.',
    hint: 'Land them, or abandon them with jj abandon.',
  },
]

const answered = (list: ReadonlyArray<ArchiveHold>) => ({ ok: true as const, output: { holds: list } })

export default defineScenes({
  plugin: 'threads',
  scenes: [
    {
      id: 'threads-holds-empty',
      label: 'No plugin holds the thread',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'threads.archiveHolds', reply: answered([]) }],
    },
    { id: 'threads-holds-loading', label: "Reading the thread's archive holds", state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'threads-holds-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'threads.archiveHolds', reply: { ok: false, error: 'ThreadsStorageFailure: database is locked — check the SQLite file' } }],
    },
    {
      id: 'threads-holds-populated',
      label: 'Three plugins hold the thread: an open goal, a failed turn, unlanded revisions',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'threads.archiveHolds', reply: answered(holds) }],
    },
    {
      id: 'threads-holds-phone',
      label: "The thread's archive holds on a phone",
      state: 'phone',
      viewport: 'phone',
      fixtures: [{ operation: 'threads.archiveHolds', reply: answered(holds) }],
    },
  ],
})
