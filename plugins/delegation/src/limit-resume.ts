import type { RunState } from '@notrecode/runs/contracts'
import { RunReason } from '@notrecode/runs/run-control'
import { DateTime } from 'effect'
import { oneLine } from './turn-children.ts'

/**
 * A child whose turn stopped on a spend or a rate limit is started again once the limit resets (owner, 2026-12-20). The
 * 14-day audit of that day found five threads whose work never landed: one of them spent its weekly plan and sat failed
 * for good, another promised a re-run "once a cheap model is available" and nobody re-ran it. A failed child reaches its
 * coordinator once (`open-failures.ts` repeats it in every later report), and a `runs.retry` replays the message the
 * failed turn already holds, so the way back is a NEW message on the child's own thread and a fresh turn.
 *
 * Everything here is a decision over what a failed run recorded: which failures are limits at all, when the limit resets
 * and whether a person's own choices (a cancelled turn, an account turned off) outrank starting it again.
 */

/** One account's routing state, as `accounts.list` reports it: enough to see a turned-off account and a spent one's reset. */
export interface AccountLimit {
  readonly id: string
  readonly enabled: boolean
  /** When a spent plan resets, as the account's last quota read knows it; `null` when it names none. */
  readonly exhaustedUntil: number | null
}

export interface LimitResumeQuestion {
  /** The failed turn: the failure a resume answers, once. */
  readonly failedRun: string
  readonly state: RunState
  /** The run's failure reason, `<ErrorName>: <detail> — <hint>` (`RunReason` in runs). */
  readonly reason: string | null
  readonly failedAt: number
  /** How long to wait when neither the failure nor the account names a reset. */
  readonly afterMillis: number
  /** The account the turn ran as, from its run input; `null` when it named none. */
  readonly runAccount: string | null
  readonly accounts: ReadonlyArray<AccountLimit>
  /** The failure a resume already answered for this child, if any: a child is started again once, until its own work succeeds. */
  readonly answeredRun: string | null
}

export type LimitResumeDecision =
  | { readonly _tag: 'resume'; readonly resumeAt: number; readonly account: string | null }
  | { readonly _tag: 'skip'; readonly why: 'not-failed' | 'not-a-limit' | 'already-resumed' | 'account-disabled' }

/** Another subagent of the same coordinator that took the stopped child's work. */
export interface LimitResumeOtherChild {
  readonly title: string
  readonly threadId: string
  readonly why: 'same-title' | 'named-thread'
}

/** The CLI route a turn can move to before the reset, when a person did not pick one. */
export interface LimitResumeMove {
  readonly harness: string
  readonly model: string
}

export interface LimitResumeInput {
  readonly enabled: boolean
  readonly now: number
  readonly question: LimitResumeQuestion
  /** A child the coordinator delegated since the stop whose title matches or whose task names the stopped child. */
  readonly otherChild: LimitResumeOtherChild | null
  /** The stopped child was archived, resolved or stopped. */
  readonly closed: boolean
  /** Its own time limit already covers the stopped turn. */
  readonly timeLimitPassed: boolean
  /** What `agent.cliFallback` answers before the reset; null when none or not asked. */
  readonly move: LimitResumeMove | null
}

export type LimitResumePlan =
  | {
      readonly _tag: 'skip'
      readonly why: 'disabled' | 'not-failed' | 'not-a-limit' | 'already-resumed' | 'account-disabled' | 'closed' | 'time-limit' | 'given-away'
      readonly otherChild?: LimitResumeOtherChild
    }
  | {
      readonly _tag: 'resume'
      readonly failedRun: string
      readonly resumeAt: number
      readonly account: string | null
      /** `now`: it moves to a CLI with room at once; `wait`: it waits for the reset; `due`: the reset passed and the next look starts it. */
      readonly phase: 'now' | 'wait' | 'due'
      readonly move: LimitResumeMove | null
      /** The words the coordinator's report uses for this stop. */
      readonly words: string
    }

const isoOf = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis))

/** What a settled turn stopped on, read from its summary alone. */
export class SettledTurn {
  /** Whether it stopped on a limit: the one kind of failure a wait can fix. */
  static stoppedOnLimit(this: void, run: { readonly state: RunState; readonly reason: string | null }): boolean {
    return run.state === 'failed' && run.reason !== null && RunReason.namesLimit(run.reason)
  }

  /** When the failure says the limit resets, in the order the provider wrote it. */
  static statedReset(input: { readonly reason: string; readonly failedAt: number }): number | null {
    const stamp = resetStamp.exec(input.reason)
    if (stamp?.[1] !== undefined) return utcOf(stamp[1])
    const asked = askedWait.exec(input.reason)
    if (asked?.[1] !== undefined) return input.failedAt + Number(asked[1]) * 60_000
    return null
  }

  /** Whether another subagent took this child's work: the same trimmed title, or a task naming its thread. */
  static sameWorkAs(
    this: void,
    input: {
      readonly title: string
      readonly childThread: string
      readonly other: { readonly title: string; readonly task: string }
    },
  ): 'same-title' | 'named-thread' | null {
    if (input.other.title.trim().toLowerCase() === input.title.trim().toLowerCase()) return 'same-title'
    const ids = [input.childThread, input.childThread.slice(0, 8)].filter(id => id !== '')
    return ids.some(id => input.other.task.includes(id)) ? 'named-thread' : null
  }
}

/** `until 2026-12-21T00:00:00.000Z`, and the hour-only `until 2026-12-21T00` a routing refusal writes. */
const resetStamp = /\buntil (\d{4}-\d{2}-\d{2}T\d{2}(?::\d{2}(?::\d{2}(?:\.\d+)?)?)?)Z?/u

/** `it asked to wait 300 min, over the 10 min limit`: no reset named, a wait named. */
const askedWait = /asked to wait (\d+) min/u

/** `account opencode-go-1 is spent`: the account a routing refusal blames. */
const blamedAccount = /\baccount ([\w.:-]+) (?:is spent|is exhausted)/u

/** A stamp with no timezone offset is UTC: the provider wrote it, and the sliced forms keep it that way. */
const utcOf = (stamp: string): number | null => {
  const [date, time = '00:00'] = stamp.split('T')
  const [hours = '00', minutes = '00', seconds = '00'] = time.split(':')
  const millis = Date.parse(`${date}T${hours}:${minutes}:${seconds.includes('.') ? seconds : `${seconds}.000`}Z`)
  return Number.isNaN(millis) ? null : millis
}

/** The one decision and the two texts built over a turn that stopped on a limit. */
export class LimitResume {
  /** A timestamp leases the failed turn until a newer turn appears. A definitive refusal has no lease. */
  static answeredRun(this: void, row: { readonly limit_resumed_run: string | null; readonly limit_resumed_at: number | null }, latest: string, now: number) {
    if (row.limit_resumed_run === latest && row.limit_resumed_at !== null && now - row.limit_resumed_at >= 60_000) return null
    return row.limit_resumed_run
  }

  /**
   * What to do with one failed turn: start it again at `resumeAt` (the reset it or its account named, else the configured
   * wait), or leave it for the coordinator's report. A cancelled turn is somebody's decision, an account a person turned
   * off will refuse the same way again, and a failure already answered is not answered twice.
   */
  static of(this: void, question: LimitResumeQuestion): LimitResumeDecision {
    if (question.state !== 'failed') return { _tag: 'skip', why: 'not-failed' }
    if (question.reason === null || !RunReason.namesLimit(question.reason)) return { _tag: 'skip', why: 'not-a-limit' }
    if (question.answeredRun !== null) return { _tag: 'skip', why: 'already-resumed' }

    const blamed = blamedAccount.exec(question.reason)?.[1] ?? null
    const account = blamed ?? question.runAccount
    const known = account === null ? undefined : question.accounts.find(each => each.id === account)
    if (known !== undefined && !known.enabled) return { _tag: 'skip', why: 'account-disabled' }

    const resumeAt =
      SettledTurn.statedReset({ reason: question.reason, failedAt: question.failedAt }) ?? known?.exhaustedUntil ?? question.failedAt + question.afterMillis
    return { _tag: 'resume', resumeAt, account }
  }

  /**
   * What both the report and the sweep decide about one stopped child: whether it continues by itself, when, and on
   * what. One function keeps the words the coordinator read and what the sweep then does the same answer.
   */
  static planOf(this: void, input: LimitResumeInput): LimitResumePlan {
    if (!input.enabled) return { _tag: 'skip', why: 'disabled' }
    const verdict = LimitResume.of(input.question)
    if (verdict._tag === 'skip') return verdict
    if (input.closed) return { _tag: 'skip', why: 'closed' }
    if (input.timeLimitPassed) return { _tag: 'skip', why: 'time-limit' }
    if (input.otherChild !== null) return { _tag: 'skip', why: 'given-away', otherChild: input.otherChild }

    const phase = input.now < verdict.resumeAt ? (input.move === null ? 'wait' : 'now') : 'due'
    const move = phase === 'now' ? input.move : null
    const words =
      phase === 'now' && move !== null
        ? `stopped on a limit, continues by itself on ${move.harness}`
        : `stopped on a limit, continues by itself at ${isoOf(verdict.resumeAt)}`

    return { _tag: 'resume', failedRun: input.question.failedRun, resumeAt: verdict.resumeAt, account: verdict.account, phase, move, words }
  }

  /**
   * What the child reads when it starts again: the task restated in its own thread, since a turn that failed left its own
   * answer unsettled, and the reason it stopped so it does not read the failure as a verdict on its work.
   */
  static text(
    this: void,
    input: {
      readonly task: string
      readonly reason: string | null
      /** The limit still stands: the turn runs on another of the agent's routes. */
      readonly elsewhere: boolean
    },
  ) {
    return [
      `Your last turn stopped on a limit, not on the task${input.reason === null ? '' : `: ${oneLine(input.reason, 200)}`}`,
      `${input.elsewhere ? 'Another account has room' : 'The limit has reset'}, so the task is worth another attempt now. Continue where it stopped; do not start over.`,
      input.task,
    ].join('\n\n')
  }
}
