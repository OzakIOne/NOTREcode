import type { Thread } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import type { TeamFeedProblem, TeamVisibilityLevel } from './contracts.ts'
import { type FeedAttendance, nobodyWatching } from './presence.ts'
import { Visibility, type VisibilityRow } from './visibility.ts'

/**
 * What a teammate sees of one installation's threads: only the ones its visibility lets it see, with the title, the shared
 * repository key, the level and the run state, never a transcript. `team.feed` joins these rows from every member of a
 * team; `team.peer.feed` answers them for the caller's installation.
 *
 * A row is the enumerated fields and nothing else, and its title goes through the federation redactor here rather than on
 * the way out: a title is free text a person typed, so it may hold a credential or a home path, and a teammate must read
 * the same redacted title whether federation's own redaction is on or off.
 */

/** Replaces what a title may not carry; `team.feed` takes an installation's own rules, the default is federation's. */
export type Redact = (text: string) => string

/**
 * The redactor a caller hands `Feed.rows` comes from its own plugin setup (`makeRedactor` reads the home path and the named
 * environment values when it is made), so a row costs one pass over the compiled rules and two kernels in one process keep
 * their own homes. Nothing is cached here: the projection stays pure, and the rules belong to whoever serves it.
 */

/** How many teammates one feed asks at once: a wedged member costs one slot, never the whole feed. */
export const feedConcurrency = 4

/** How long one member's answer may take (ms). The setting is `team.feedTimeoutMs`; this is the default. */
export const defaultFeedTimeoutMs = 3_000

/** The setting that bounds one teammate's answer, per installation, project or thread. */
export const feedTimeoutSetting = 'team.feedTimeoutMs'

/** One question to one member: the installation it is sent to, and the call to make. */
export interface FeedAsk<A, R = never> {
  readonly member: string
  readonly ask: Effect.Effect<A, TeamFeedProblem, R>
}

/** What a bounded fan-out came back with: the answers that arrived, and one problem per member that did not. */
export interface FeedAnswers<A> {
  readonly answered: ReadonlyArray<A>
  readonly problems: ReadonlyArray<TeamFeedProblem>
}

/** One visible thread with the level it resolved to and the owner-keyed id a teammate refers to it by. */
export interface VisibleThread {
  readonly thread: Thread
  readonly resource: string
  readonly level: 'team' | 'steerable'
}

/** One local thread with the visibility level it resolved to, before the private ones are dropped. */
export interface TeamThread {
  readonly thread: Thread
  readonly resource: string
  readonly level: TeamVisibilityLevel
}

/**
 * The run a teammate may see: its id and state, and nothing of its input or output. `heldUntrusted` is the one hold it may
 * name: nobody trusts the project that turn runs in yet, so trusting it is the whole wait, and a teammate's row can say so.
 */
export interface FeedRun {
  readonly id: string
  readonly status: string
  readonly heldUntrusted?: boolean
}

/** One row of `team.feed`, in the shape the contract answers: never a message, never a hint of a private thread. */
export interface FeedRow {
  readonly team: string
  readonly thread: string
  readonly title: string
  readonly project: string
  /** This installation's name in the roster (the owner of the thread). */
  readonly owner: string
  readonly level: 'team' | 'steerable'
  readonly updatedAt: number
  readonly run: FeedRun | null
  /** People watching the thread right now, counted on the installation that hosts it; never who they are. */
  readonly watchers: number
  /** True when a person watches it now: an agent run is the row's `run`, never an audience. */
  readonly attended: boolean
}

/** The feed rules: which threads a team may see, and how rows from several installations join. */
export class Feed {
  /** The threads of one installation that this team may see, resolved through the thread-then-project precedence. */
  static readonly shown = (threads: ReadonlyArray<TeamThread>): ReadonlyArray<VisibleThread> =>
    threads.flatMap(each => (Visibility.visible(each.level) ? [{ thread: each.thread, resource: each.resource, level: each.level }] : []))

  /** The same, resolving the level first: the threads of one installation this team may see. */
  static readonly visible = (options: {
    readonly threads: ReadonlyArray<Thread>
    readonly rows: ReadonlyArray<VisibilityRow>
    /** The owner-keyed id of a local thread: `notre://<this installation>/thread/<id>`. */
    readonly resourceOf: (thread: string) => string
  }): ReadonlyArray<VisibleThread> =>
    Feed.shown(
      options.threads.map(thread => ({
        thread,
        resource: options.resourceOf(thread.id),
        level: Visibility.resolve({ thread: thread.id, project: thread.project, rows: options.rows }),
      })),
    )

  /** The rows one installation contributes, with the run state of each thread when it knows one. */
  static readonly rows = (options: {
    readonly team: string
    readonly repoKey: string
    readonly owner: string
    readonly visible: ReadonlyArray<VisibleThread>
    readonly runs?: ReadonlyMap<string, FeedRun> | undefined
    /** Who watches each thread on this installation, from `presence.list`; absent when it is not served. */
    readonly attendance?: ReadonlyMap<string, FeedAttendance> | undefined
    /** The redactor titles go through: the rules of the installation serving this row. */
    readonly redact: Redact
  }): ReadonlyArray<FeedRow> =>
    options.visible.map(({ thread, resource, level }) => {
      const attendance = options.attendance?.get(thread.id) ?? nobodyWatching
      return {
        team: options.team,
        thread: resource,
        title: options.redact(thread.title),
        project: options.repoKey,
        owner: options.owner,
        level,
        updatedAt: thread.updatedAt,
        run: options.runs?.get(thread.id) ?? null,
        watchers: attendance.watchers,
        attended: attendance.attended,
      }
    })

  /**
   * The run one of this installation's threads reports, from the `runs.list` row that describes it: its id and state, and
   * the hold when the only thing keeping its turn back is that nobody trusts its project yet. A hold for another reason,
   * and a run of no hold, carry no flag: the teammate's row keeps the run's own words.
   */
  static readonly runOf = (row: {
    readonly runId: string
    readonly state: string
    readonly held?: { readonly untrusted?: boolean | undefined } | undefined
  }): FeedRun => ({
    id: row.runId,
    status: row.state,
    ...(row.held?.untrusted === true ? { heldUntrusted: true } : {}),
  })

  /** Newest first, one row per thread: two installations answering about the same thread never double it. */
  static readonly merge = (rows: ReadonlyArray<FeedRow>): ReadonlyArray<FeedRow> => {
    const byThread = new Map<string, FeedRow>()
    for (const row of rows) if (!byThread.has(row.thread)) byThread.set(row.thread, row)
    return [...byThread.values()].sort(
      (left, right) => right.updatedAt - left.updatedAt || (left.thread < right.thread ? -1 : left.thread > right.thread ? 1 : 0),
    )
  }

  /**
   * Asks every member at once, `feedConcurrency` at a time, and gives each of them `timeoutMs` to answer: a member that
   * hangs costs one timeout, never the sum of the members' timeouts. Answers and problems keep the roster's order, so a
   * person reads the same list whatever order the machines answered in.
   */
  static readonly gather = <A, R = never>(options: {
    readonly asks: ReadonlyArray<FeedAsk<A, R>>
    readonly timeoutMs: number
    readonly onTimeout: (member: string) => TeamFeedProblem
    readonly concurrency?: number | undefined
  }): Effect.Effect<FeedAnswers<A>, never, R> =>
    Effect.map(
      Effect.forEach(
        options.asks,
        entry =>
          Effect.result(
            Effect.timeoutOrElse({
              duration: options.timeoutMs,
              orElse: () => Effect.fail(options.onTimeout(entry.member)),
            })(entry.ask),
          ),
        { concurrency: options.concurrency ?? feedConcurrency },
      ),
      results => {
        const answered: Array<A> = []
        const problems: Array<TeamFeedProblem> = []
        for (const result of results) {
          if (result._tag === 'Success') answered.push(result.success)
          else problems.push(result.failure)
        }
        return { answered, problems }
      },
    )
}
