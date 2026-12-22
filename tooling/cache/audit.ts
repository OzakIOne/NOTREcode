import { Clock, Effect, Option, Schema } from 'effect'
import { Gates } from '../gates/gates.ts'
import { type CacheContext, taskKey } from './cache.ts'
import { readTree } from './inputs.ts'
import { Stores } from './store.ts'
import type { Task } from './tasks.ts'

/**
 * The nightly check on the shared cache: every task whose signed pass the store already holds is rerun with the cache
 * unread, and the fresh verdict is compared with the stored one. A content-addressed key means the two describe the same
 * bytes, so a disagreement is either a nondeterministic task or a pass that lied; both are worth a report. Nothing is
 * deleted unless `--drop` asks: a stored pass is another machine's work, and a person decides to throw it away.
 *
 * Only the gates the cache serves as named tasks are audited here; a `vitest` pass is per test file and its key comes
 * from a recorded import manifest, which chunk 6 audits once test-select records footprints.
 */

class AuditUsage extends Schema.TaggedError<AuditUsage>()('AuditUsage', { message: Schema.String, hint: Schema.String }) {}

export interface AuditRow {
  readonly task: string
  readonly key: string
  /** The machine whose key signed the stored pass, which is who has to be believed or corrected. */
  readonly writer: string | undefined
  readonly stored: boolean
  readonly fresh: boolean
  readonly at: string
  /** The last lines the rerun printed, so the report says what broke without a second run. */
  readonly output: string
  /** The stores that removed the entry under `--drop`. */
  readonly dropped: ReadonlyArray<string>
  /** The stores that hold the entry and refused to remove it, so `--drop` never claims a removal it did not make. */
  readonly refused: ReadonlyArray<string>
}

export interface AuditOutcome {
  /** Passes rerun and compared, inside the window. */
  readonly checked: number
  /** Passes held outside the window, or for a task this run does not know: reported, not compared. */
  readonly skipped: number
  readonly rows: ReadonlyArray<AuditRow>
}

/** A disagreement is the report; an audit that only skipped is clean. */
export const exitCodeOf = (outcome: AuditOutcome) => (outcome.rows.length === 0 ? 0 : 1)

const tail = (text: string, lines = 20) => text.split('\n').slice(-lines).join('\n')

/**
 * The start of the window: an ISO instant, or a duration back from now (`30m`, `24h`, `7d`). Undefined means every pass
 * the store holds.
 */
const windowStart = Effect.fn('cache audit window')(function* (since: string | undefined) {
  if (since === undefined) return undefined
  const duration = /^(\d+)([mhd])$/u.exec(since)
  if (duration !== null) {
    const amount = Number(duration[1])
    const unit = duration[2] === 'm' ? 60_000 : duration[2] === 'h' ? 3_600_000 : 86_400_000
    return (yield* Clock.currentTimeMillis) - amount * unit
  }
  const instant = Date.parse(since)
  if (Number.isNaN(instant))
    return yield* new AuditUsage({
      message: `--since ${since} is neither a duration nor an instant`,
      hint: 'Write `24h`, `7d` or `30m`, or an ISO instant such as 2026-11-29T00:00:00Z.',
    })

  return instant
})

export const audit = Effect.fn('cache audit')(function* (input: {
  readonly context: CacheContext
  readonly tasks: ReadonlyArray<Task>
  readonly since: string | undefined
  readonly drop: boolean
}) {
  const start = yield* windowStart(input.since)
  const tree = yield* readTree(input.context.cwd)
  const rows: Array<AuditRow> = []
  let checked = 0
  let skipped = 0
  for (const task of input.tasks) {
    const { key } = yield* taskKey({ task, tree, context: input.context })
    const found = yield* Stores.lookup({ stores: input.context.stores, key, trust: input.context.trust, trusted: input.context.trusted })
    if (Option.isNone(found)) continue
    const earned = found.value.entry
    if (start !== undefined && Date.parse(earned.at) < start) {
      skipped++
      continue
    }
    checked++
    const [command = '', ...args] = task.command
    const result = yield* Gates.runCommand({ command, args, cwd: input.context.cwd, timeout: '1800 seconds' })
    const fresh = result.code === 0 && !result.timedOut
    if (fresh === earned.ok) continue
    const dropped: Array<string> = []
    const refused: Array<string> = []
    if (input.drop) {
      for (const store of input.context.stores) {
        if (yield* store.del(key)) dropped.push(store.name)
        else refused.push(store.name)
      }
    }
    rows.push({
      task: task.name,
      key,
      writer: earned.signer,
      stored: earned.ok,
      fresh,
      at: earned.at,
      output: tail(`${result.stdout}\n${result.stderr}`.trim()),
      dropped,
      refused,
    })
  }

  return { checked, skipped, rows } satisfies AuditOutcome
})
