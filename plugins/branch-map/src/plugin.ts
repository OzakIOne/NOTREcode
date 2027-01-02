import { questionsList } from '@notrecode/agent-loop/questions'
import { delegationRunning } from '@notrecode/delegation/contracts'
import { type LandingQueueEntry, landingQueue } from '@notrecode/integration-queue/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { ContentHash } from '@notrecode/kernel/hash'
import { CallerGrant, CurrentInvocation } from '@notrecode/kernel/invocation'
import { isLoaded, Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { runsList } from '@notrecode/runs/contracts'
import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { trunkCommit, vcsLog, workspacesGet } from '@notrecode/workspace/contracts'
import { Array, Clock, Effect, Fiber } from 'effect'
import { type BranchMapCounts, type BranchSource, BranchMapUnavailable, branchMapCounts, branchMapRead, type TrunkSync } from './contracts.ts'
import { countsOf, deriveBranches, type ThreadFacts, withinWindow } from './model.ts'
import { branchMapCard, branchMapPanel } from './ui-metadata.ts'

export interface BranchMapOptions {
  /** Parked branches untouched for longer leave the map. Default 14 days. */
  readonly windowDays?: number
}

const defaultWindowDays = 14
/** The most revisions one read lists: a busy repository's whole fleet of agents, bounded. */
const revisionLimit = 1_000
const day = 86_400_000
/** How long the card's counts answer from the last read before it reads again behind them. */
const countsFresh = 30_000
/** The most repositories whose last numbers are kept: a card reads a handful of them, so a long-lived server stays bounded. */
const measuredRepositories = 32

/**
 * What a card shows of a count, as one short hash: every field `countsOf` answers but `readAt`, which moves on every read
 * of the repository while the numbers stay where they were. A hash is kept, never an answer.
 */
const numbersOf = (counts: BranchMapCounts): string =>
  ContentHash.short(
    JSON.stringify([
      counts.root,
      counts.question,
      counts.conflict,
      counts.landing,
      counts.working,
      counts.live,
      counts.parked,
      counts.states.map(state => [state.label, state.mark, state.branches]),
    ]),
  )

/** The ledger writes its own local `YYYY-MM-DD HH:MM:SS`; a line it never saw counts as queued now. */
const ledgerTime = (since: string | null, now: number) => {
  const at = since === null ? Number.NaN : new Date(since.replace(' ', 'T')).getTime()
  return Number.isNaN(at) ? now : at
}

/** A queue line still in flight reads as landing; a pushed one as landed when it settled; a refused or cancelled one says nothing. */
const landingFact = (
  entry: LandingQueueEntry,
  now: number,
): ReadonlyArray<readonly [string, { readonly status: 'queued' | 'landed'; readonly at: number }]> => {
  if (entry.status === 'queued' || entry.status === 'held' || entry.status === 'running')
    return [[entry.bookmark, { status: 'queued', at: ledgerTime(entry.since, now) }]]
  if (entry.status === 'pushed') return [[entry.bookmark, { status: 'landed', at: ledgerTime(entry.since, now) }]]
  return []
}

/** The most threads one `delegation.running` read takes. */
const subagentsBatch = 100

/** The most revisions one side of the trunk count lists; a trunk further apart than that reads as this many. */
const syncLimit = 500

/** Local main against its remote, from two `vcs.log` ranges; no remote trunk, or a range that fails, leaves it unknown. */
const syncOf = (kernel: KernelShape, log: typeof vcsLog.output.Type): Effect.Effect<TrunkSync | null> => {
  const local = log.landmarks.find(landmark => landmark.id === 'trunk')
  const remote = log.landmarks.find(landmark => landmark.id === 'trunk-remote')
  const localId = local?.changeId
  const remoteId = remote?.changeId
  if (local === undefined || remote === undefined || localId == null || remoteId == null) return Effect.succeed(null)
  const timeOf = (changeId: string, range: ReadonlyArray<{ readonly timestamp: number }> = []) =>
    log.revisions.find(revision => revision.changeId === changeId)?.timestamp ??
    (range.length === 0 ? null : Math.max(...range.map(revision => revision.timestamp)))
  if (localId === remoteId) {
    const at = timeOf(localId)
    return Effect.succeed({ remote: remote.label, ahead: 0, behind: 0, at, remoteAt: at })
  }
  const range = (revset: string) =>
    kernel.invoke(vcsLog, { root: log.root, revset, limit: syncLimit, recordedOnly: true }).pipe(Effect.map(read => read.revisions))
  return Effect.all([range(`${remote.label}..${local.label}`), range(`${local.label}..${remote.label}`)], { concurrency: 2 }).pipe(
    Effect.map(([ahead, behind]) => ({
      remote: remote.label,
      ahead: ahead.length,
      behind: behind.length,
      at: timeOf(localId, ahead),
      remoteAt: timeOf(remoteId, behind),
    })),
    Effect.orElseSucceed(() => null),
  )
}

/**
 * The branch map's one read. `vcs.log` draws the graph; `runs.list` and `questions.list` say which thread works or waits
 * on the person, `landing.queue` which bookmark lands. Each of those three is optional: a plugin that is off, failed, or a read
 * the caller's grant does not cover leaves its states unknown and is reported, and the map still draws. Every `vcs.log` is
 * `recordedOnly`: the map shows revisions, so it neither records the working copy nor waits behind the agents' jj commands.
 */
/** `notre branch-map`: one line per branch with its state and thread, then each source and whether it answered. */
const branchMapExposure: ToolExposure = {
  _tag: 'Tool',
  operation: branchMapRead.id,
  title: 'Branch map',
  readOnly: true,
  cli: { path: ['branch-map'] },
  render: {
    _tag: 'Text',
    lines: [
      '{trunk} · {root}',
      { each: 'branches', lines: ['{state|pad:10}{name}[[ · {thread.title}]]'], empty: 'no branch off {trunk} in the window' },
      { each: 'sources', lines: ['{source}: {state}[[ — {message}]]'] },
    ],
  },
}

export const branchMapPlugin = (options: BranchMapOptions = {}) =>
  definePlugin({
    id: 'branch-map',
    version: '0.1.0',
    operations: [branchMapRead, branchMapCounts],
    setup: Effect.sync(() => {
      /** `trunkSync` lists two more ranges of revisions (`syncOf`): the card's counts say nothing of it, so they leave it out. */
      const read = Effect.fn('branch-map read')(function* (input: typeof branchMapRead.input.Type, asked: { readonly trunkSync: boolean }) {
        const kernel = yield* Kernel
        const grant = yield* CallerGrant
        const now = yield* Clock.currentTimeMillis
        const windowDays = input.windowDays ?? options.windowDays ?? defaultWindowDays
        const sources: globalThis.Array<BranchSource> = []
        const unavailable = (source: BranchSource['source'], message: string) =>
          Effect.sync(() => {
            sources.push({ source, state: 'unavailable', message })
            return undefined
          })
        /** One optional source: `undefined` when it is off, withheld or did not answer, with the reason beside the map. */
        const optional = <A, E, R>(source: BranchSource['source'], operation: string, effect: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            if (!(yield* isLoaded(kernel, operation))) return yield* unavailable(source, `${operation} is off: turn on its plugin to see these states.`)
            if (grant !== undefined && !grant.has(operation))
              return yield* unavailable(source, `Your access does not include ${operation}; its states show as unknown.`)
            return yield* effect.pipe(
              Effect.tap(() => Effect.sync(() => sources.push({ source, state: 'ok', message: null }))),
              Effect.catchCause(() => unavailable(source, `${operation} did not answer; its states show as unknown.`)),
            )
          })

        const log = yield* kernel
          .invoke(vcsLog, {
            ...(input.root === undefined ? {} : { root: input.root }),
            ...(input.thread === undefined ? {} : { thread: input.thread }),
            limit: revisionLimit,
            recordedOnly: true,
          })
          .pipe(
            Effect.mapError(
              error =>
                new BranchMapUnavailable({
                  message: `The project's revisions could not be read: ${'message' in error && typeof error.message === 'string' ? error.message : error._tag}`,
                  hint: 'Open the map from a thread whose project uses jj, or turn on the workspace plugin.',
                }),
            ),
          )
        if (log.vcs !== 'jj')
          return yield* new BranchMapUnavailable({
            message: `${log.root} uses ${log.vcs}; the branch map reads jj bookmarks and workspaces.`,
            hint: 'Open the map from a thread whose project uses jj, or use the VCS graph for git.',
          })
        sources.push({ source: 'vcs', state: 'ok', message: null })

        const [runs, questions, queue] = yield* Effect.all(
          [
            optional('runs', 'runs.list', kernel.invoke(runsList, { states: ['queued', 'running', 'waitingApproval'], limit: 1000 })),
            optional('questions', 'questions.list', kernel.invoke(questionsList, { status: 'open', limit: 200 })),
            optional('landing', 'landing.queue', kernel.invoke(landingQueue, {}).pipe(Effect.map(answer => answer.entries))),
          ],
          { concurrency: 'unbounded' },
        )
        const facts = (working: ReadonlySet<string> | null): ThreadFacts => ({
          working,
          waiting:
            questions === undefined
              ? null
              : new Map(
                  questions.flatMap(question =>
                    [question.threadId, question.relayThreadId].flatMap(thread => (thread == null ? [] : [[thread, question.question] as const])),
                  ),
                ),
          landing: queue === undefined ? null : new Map(queue.flatMap(entry => landingFact(entry, now))),
        })
        const listed = new Set(log.revisions.map(revision => revision.commitId))
        // The work view lists main's head only: a workspace whose working copy already landed deeper in main is read apart.
        const landedWorkingCopies = yield* kernel
          .invoke(vcsLog, {
            root: log.root,
            revset: 'working_copies() & ::(trunk() | bookmarks("main") | bookmarks("master") | bookmarks("trunk"))',
            limit: revisionLimit,
            recordedOnly: true,
          })
          .pipe(
            Effect.map(read => read.revisions.filter(revision => !listed.has(revision.commitId))),
            Effect.orElseSucceed(() => []),
          )
        const revisions = [...log.revisions, ...landedWorkingCopies]
        const running = runs === undefined ? null : new Set(runs.flatMap(run => (run.threadId === null ? [] : [run.threadId])))
        // A subagent without a workspace of its own works in the folder of the thread that started it, so that thread's
        // branch is at work although its own turn ended. One with its own workspace has its own branch.
        const threads = new Set(revisions.flatMap(revision => revision.workspaces.flatMap(each => (each.thread === null ? [] : [each.thread]))))
        const resting = running === null ? [] : [...threads].filter(thread => !running.has(thread))
        const subagents =
          resting.length === 0 || !(yield* isLoaded(kernel, delegationRunning.id))
            ? undefined
            : grant !== undefined && !grant.has(delegationRunning.id)
              ? yield* unavailable('runs', `Your access does not include ${delegationRunning.id}; a branch only a subagent works on shows as parked.`)
              : yield* Effect.forEach(Array.chunksOf(resting, subagentsBatch), batch => kernel.invoke(delegationRunning, { threads: batch })).pipe(
                  Effect.map(read => read.flat()),
                  Effect.catchCause(() => unavailable('runs', `${delegationRunning.id} did not answer; a branch only a subagent works on shows as parked.`)),
                )
        const led = (subagents ?? []).flatMap(row =>
          row.children.some(child => child.state === 'running' && child.waitingOn === undefined && (child.threadId === null || !threads.has(child.threadId)))
            ? [row.threadId]
            : [],
        )
        const working = running === null ? null : new Set([...running, ...led])
        const branches = withinWindow(deriveBranches({ revisions, facts: facts(working) }), now - windowDays * day)
        const trunk = log.landmarks.find(landmark => landmark.id === 'trunk')?.label ?? 'main'
        const trunkSync = asked.trunkSync ? yield* syncOf(kernel, log) : null

        return { root: log.root, trunk, trunkCommit: trunkCommit(log), trunkSync, branches, sources, truncated: log.truncated, windowDays, readAt: now }
      })

      const cached = new Map<string, BranchMapCounts>()
      const reading = new Map<string, Fiber.Fiber<BranchMapCounts, BranchMapUnavailable>>()
      /**
       * The repository an input reads, which is what a count is of: `vcs.log` resolves the thread (`input.thread`, else
       * the invocation's) to its workspace folder and that folder's `.jj/repo` to the repository, whose every workspace's
       * branches the map lists, and `countsOf` leaves none of them out by thread. So the threads of one repository have
       * one answer between them. `workspaces.get` names the project a thread's workspace branched, which is that
       * repository when the project is one, and costs a stored record rather than a read of the repository. A folder
       * named outright, a thread without a workspace and a project of several repositories keep their own key, so two
       * repositories never share an answer.
       */
      const repositoryOf = Effect.fn('branch-map repository')(function* (input: typeof branchMapCounts.input.Type) {
        const own = `${input.thread ?? ''}\n${input.root ?? ''}`
        const kernel = yield* Kernel
        if (!(yield* isLoaded(kernel, workspacesGet.id))) return own
        const thread = input.thread ?? (yield* CurrentInvocation).scope.thread
        if (thread === undefined) return own
        const recorded = yield* kernel.invoke(workspacesGet, { thread }).pipe(Effect.orElseSucceed(() => null))
        // A multi-repo workspace branches one repository per member, so its folder is what the read resolves, not the project.
        if (recorded === null || recorded.vcs === 'multi') return own
        if (input.root !== undefined && input.root !== recorded.path) return own

        return recorded.project
      })
      /** One read per repository at a time, detached so a card that stops waiting still leaves the next answer warm. */
      const readCounts = Effect.fn('branch-map read counts')(function* (key: string, input: typeof branchMapCounts.input.Type) {
        const running = reading.get(key)
        if (running !== undefined) return running
        const fiber = yield* read(input, { trunkSync: false }).pipe(
          Effect.map(countsOf),
          Effect.tap(counts => Effect.sync(() => cached.set(key, counts))),
          Effect.ensuring(Effect.sync(() => reading.delete(key))),
          Effect.forkDetach,
        )
        reading.set(key, fiber)

        return fiber
      })
      /**
       * The last numbers each repository answered, so the read's own span says whether this one moved them. The card reads
       * on a timer, after every tool call and after every watched change, and most of those reads find nothing new: this is
       * what makes how many of them did countable. One short hash per repository, in memory, never persisted.
       */
      const lastNumbers = new Map<string, string>()
      /** Whether `numbers` are where the last answer of `key` left them, and remembers them under it, oldest key out first. */
      const remember = (key: string, numbers: string): boolean => {
        const before = lastNumbers.get(key)
        lastNumbers.delete(key)
        lastNumbers.set(key, numbers)
        for (const oldest of lastNumbers.keys()) {
          if (lastNumbers.size <= measuredRepositories) break
          lastNumbers.delete(oldest)
        }

        return before === numbers
      }
      /** One answer, with this read's span saying whether its numbers are where the last answer left them. */
      const measured = (key: string, answer: BranchMapCounts) =>
        Effect.gen(function* () {
          const unchanged = remember(key, numbersOf(answer))
          yield* Effect.annotateCurrentSpan({ sameAsBefore: unchanged })

          return answer
        })
      /**
       * A whole read lists a thousand revisions and takes longer than a card waits, so the owner's counts answer from the
       * last read while it is fresh, and from the stale one while the next runs. A caller under a grant reads its own
       * answer, which nobody shares: the measure of nothing-changed follows the shared one.
       * An answer shared with another thread of the repository names the folder of the read that filled it; the branches
       * it counts are the repository's, never that thread's.
       */
      const counts = Effect.fn('branch-map counts')(function* (input: typeof branchMapCounts.input.Type) {
        if ((yield* CallerGrant) !== undefined) return countsOf(yield* read(input, { trunkSync: false }))
        const key = yield* repositoryOf(input)
        const now = yield* Clock.currentTimeMillis
        const last = cached.get(key)
        if (last !== undefined && now - last.readAt < countsFresh) return yield* measured(key, last)
        const fiber = yield* readCounts(key, input)
        return yield* measured(key, last ?? (yield* Fiber.join(fiber)))
      })

      return [
        contributeUi({ plugin: 'branch-map', entries: [branchMapPanel, branchMapCard] }),
        contribute(branchMapRead).impl({ name: 'jj', strength: 'default', run: input => read(input, { trunkSync: true }) }),
        contribute(branchMapCounts).impl({ name: 'jj', strength: 'default', run: counts }),
        whenLoaded(
          exposeTools({
            name: 'branch-map',
            entries: [
              branchMapExposure,
              {
                _tag: 'Internal',
                operation: branchMapCounts.id,
                reason: "the Branch map context card's feed; branchMap.read is the exposed read with every branch's state",
              },
            ],
          }),
        ),
      ]
    }),
  })
