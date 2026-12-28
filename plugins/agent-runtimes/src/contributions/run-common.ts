import { AgentLoopFailure } from '@notrecode/agent-loop/contracts'

/** The errors a runs operation answers with; each becomes one refusal that names the run and the next step. */
export const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

export const runsFailure = (error: { readonly _tag: string }) =>
  new AgentLoopFailure({ message: `runs failed: ${error._tag}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })
