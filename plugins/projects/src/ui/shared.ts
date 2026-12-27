/* oxlint-disable antislop/no-export-bag -- the Projects list, overview, page and tests share these pure helpers; a namespace class would only add a level between them. */
import { Html } from '@effect/ui/html'
import { KernelClient } from '@notrecode/web-plugin/client'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { Clock, Context, Effect, Option, Schema, Stream } from 'effect'
import type { CheckRow, PartValue, ReviewsPart, SummaryPart, UnknownPart } from '../contracts.ts'
import { projectsSummary } from '../contracts.ts'

/** The four parts the Projects list reads for each project. */
export const ListSummaryParts = ['threads', 'reviews', 'pullRequests', 'history'] as const satisfies ReadonlyArray<SummaryPart>

/** Every part the project Overview reads, in the order it paints them; only the Overview reads `checks`. */
export const SummaryParts = [...ListSummaryParts, 'checks'] as const satisfies ReadonlyArray<SummaryPart>

/** The most projects one `projects.summary` call takes. */
const summaryLimit = 50

/** Splits a project list into calls of at most 50 paths, in order, each path once. */
export const batchesOf = (projects: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> => {
  const unique = [...new Set(projects)]
  const batches: Array<ReadonlyArray<string>> = []
  for (let index = 0; index < unique.length; index += summaryLimit) batches.push(unique.slice(index, index + summaryLimit))
  return batches
}

/** Each part's own change signals: threads watches threads and runs, reviews its own changes, the forge reads settings and reloads. */
export const summaryChanges = (part: SummaryPart): Stream.Stream<void, never, KernelClient> =>
  part === 'threads'
    ? changeEvents({ watch: ['threads.watch', 'runs.watch'], reloads: true })
    : part === 'reviews'
      ? changeEvents({ watch: ['threads.factsChanges'], reloads: true })
      : changeEvents({ settings: key => key.startsWith('workspace.pullRequests'), reloads: true })

/** Counts at or past the read's cap read as `50+`, never as a smaller number. */
export const cappedCount = (count: number, capped: boolean): string => (capped ? '50+' : String(count))

export const changeLabel = (waiting: number, capped: boolean): string => {
  const count = cappedCount(waiting, capped)
  return `${count} ${!capped && waiting === 1 ? 'change' : 'changes'} to review`
}

export const reviewLine = (reviews: ReviewsPart): string => (reviews.waiting <= 0 ? '' : changeLabel(reviews.waiting, reviews.capped))

export const partLabels = { threads: 'Threads', reviews: 'Reviews', pullRequests: 'Pull requests', history: 'History', checks: 'Checks' } as const

export const isPartName = (part: string): part is SummaryPart =>
  part === 'threads' || part === 'reviews' || part === 'pullRequests' || part === 'history' || part === 'checks'

/** The pull request check row whose commit or open head bookmark a revision matches; no match says none. */
export const matchedCheckRow = (rows: ReadonlyArray<CheckRow>, commits: ReadonlyArray<string>, bookmarks: ReadonlyArray<string> = []): CheckRow | undefined => {
  const commitSet = new Set(commits)
  const byCommit = rows.find(row => (row.headCommit !== null && commitSet.has(row.headCommit)) || (row.mergeCommit !== null && commitSet.has(row.mergeCommit)))
  if (byCommit !== undefined) return byCommit
  const branches = new Set(bookmarks)
  return rows.find(row => row.open && branches.has(row.head))
}

export const isFactUnknown = (value: PartValue | undefined): boolean =>
  value !== undefined && value._tag === 'Unknown' && (value.reason === 'notRepository' || value.reason === 'noRemote')

export const nameOfPath = (path: string): string =>
  path
    .split('/')
    .filter(segment => segment !== '')
    .at(-1) ?? path

export const panelId = (scope: string, name: string): string => (scope === '' ? name : `${name}-${scope}`)

export const tabRef = (scope: string, tab: string) => Html.ref(panelId(scope, `project-tab-${tab}`), 'button')

const FailureFields = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
})

const knownReason = (reason: string | undefined): UnknownPart['reason'] | undefined => {
  if (reason === 'off' || reason === 'denied' || reason === 'failed' || reason === 'noToken' || reason === 'noRemote' || reason === 'notRepository')
    return reason
  return undefined
}

const errorReason = (reason: string | undefined, tag: string): UnknownPart['reason'] => {
  const known = knownReason(reason)
  if (known !== undefined) return known
  if (tag === 'OperationDenied') return 'denied'
  if (tag === 'VcsRepositoryNotFound') return 'notRepository'
  return 'failed'
}

/** A failed read as the Unknown a part shows: its own message and next step, the reason the error names. */
export const unknownFromError = (error: unknown): UnknownPart => {
  const decoded = Option.getOrNull(Schema.decodeUnknownOption(FailureFields)(error))
  const tag = decoded?._tag ?? ''
  const reason = errorReason(decoded?.reason, tag)
  const message = decoded?.message?.trim() ?? ''
  const hint = decoded?.hint?.trim() ?? ''
  return {
    _tag: 'Unknown',
    reason,
    message: message === '' ? `The read failed${tag === '' ? '.' : ` (${tag}).`}` : message,
    hint: hint === '' ? 'Retry when the source answers; the other parts stay readable.' : hint,
  }
}

/** Reads one summary part for `projects`, one `projects.summary` call per 50 paths. */
export const readSummaryRows = Effect.fn('projects summary read')(function* (
  client: Context.Service.Shape<typeof KernelClient>,
  part: SummaryPart,
  projects: ReadonlyArray<string>,
) {
  const answers = yield* Effect.forEach(batchesOf(projects), batch => client.invoke(projectsSummary, { part, projects: batch }), {
    concurrency: 4,
  })
  const now = yield* Clock.currentTimeMillis

  return { rows: answers.flatMap(answer => answer.rows), now }
})
