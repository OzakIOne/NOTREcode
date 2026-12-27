import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { RunError } from './contracts.ts'

/**
 * One ready backlog item, as the pool may see it: who made it, and the ask behind it. The ask is the one stamped on the
 * item when a person's thread made it, or the still-open ask of the thread it links — the caller reads the workstream and
 * passes a name only for an ask that is open, so an item whose ask closed behind it passes `null` here.
 */
export const PoolItem = Schema.Struct({
  id: Schema.String,
  createdBy: Schema.Literals(['human', 'agent', 'service']).annotate({
    description: 'Who created the item: a person, an agent of this board, or an imported or tracker-synced service.',
  }),
  ask: Schema.NullOr(Schema.String).annotate({
    description: 'The ask this item carries, or the open ask of the thread it links; null when nothing a person asked for is behind it.',
  }),
})
export type PoolItem = typeof PoolItem.Type

/** Why nothing started, or `none` when something does: the one word every surface shows beside the count. */
const PoolIdle = Schema.Literals(['none', 'off', 'atMinimum', 'atMaximum', 'load', 'loadUnknown', 'emptyQueue', 'blocked'])
type PoolIdle = typeof PoolIdle.Type

export const PoolInput = Schema.Struct({
  trigger: Schema.Literals(['minimum', 'request']).annotate({
    description:
      'Why the pool acts: `minimum` starts work no person asked for in this press, so only what a person authorized starts; `request` is a call somebody made, so any item this board may start, made by a person or an agent, starts.',
  }),
  minimum: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: 'How many turns the pool keeps working; 0 turns the minimum off, and nothing starts on its own.',
  }),
  maximum: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: 'The most turns that may hold a place; null leaves this call without a ceiling.',
  }),
  occupied: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: 'Places taken: every turn holding a slot, a parked one included, plus the turns in line and the starts in flight. What the maximum stops.',
  }),
  working: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description:
      'Turns that work right now: state running with no pending wait and no pending approval, the caller’s excluded threads left out. What the minimum keeps up.',
  }),
  cap: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({ description: 'The most one call may start.' }),
  load: Schema.NullOr(Schema.Number).annotate({ description: 'The host 1-minute load, or null when it could not be read.' }),
  loadBelow: Schema.NullOr(Schema.Number).annotate({
    description: 'Load at or above which nothing starts; null leaves this call without a load gate.',
  }),
  items: Schema.Array(PoolItem).annotate({ description: 'The ready queue, in the order it should be started.' }),
})
export type PoolInput = typeof PoolInput.Type

export interface PoolPlan {
  /**
   * The ids to start, in the order they were given. Never a count: a number over the filtered queue says nothing about
   * which items are the first N of the caller's own list, and a caller that sliced its list started one nobody asked for.
   */
  readonly start: ReadonlyArray<string>
  readonly idle: PoolIdle
  /** The reason line: the same decision in words a person reads on the count, in the popover and on the run row. */
  readonly words: string
}

/** What a person asked for: an item a person made, or one an ask stands behind — its own, or its thread's still open one. */
const askedFor = (item: PoolItem) => item.createdBy === 'human' || item.ask !== null

/** What this board may start at all, asked or not: never an imported or tracker-synced item. */
const onBoard = (item: PoolItem) => item.createdBy !== 'service'

/**
 * The pool's one decision: how many ready items to start so the working turns stay between a minimum and a maximum, and
 * the reason line when none start. Read-only and pure — the caller reads the counts, the load and the queue, and starts
 * what this answers.
 *
 * A count that could not be read stops everything and says so: an unknown load is no gate to pass, and a maximum nobody
 * could count is no ceiling to stand under. The minimum only starts what a person asked for; a call somebody made starts
 * any item this board may start.
 */
export const planPool = (input: PoolInput): PoolPlan => {
  const startable = input.items.filter(item => (input.trigger === 'minimum' ? onBoard(item) && askedFor(item) : onBoard(item)))
  const band = `${input.working} working, minimum ${input.minimum}${input.maximum === null ? '' : `, maximum ${input.maximum}`}`
  if (input.trigger === 'minimum' && input.minimum <= 0) return { start: [], idle: 'off', words: 'The minimum is 0: nothing starts on its own.' }
  if (input.loadBelow !== null && input.load === null) return { start: [], idle: 'loadUnknown', words: 'The host load could not be read, so nothing starts.' }
  if (input.loadBelow !== null && input.load !== null && input.load >= input.loadBelow)
    return { start: [], idle: 'load', words: `Host load ${input.load} is at or above ${input.loadBelow}: nothing starts.` }
  if (input.maximum !== null && input.occupied >= input.maximum)
    return { start: [], idle: 'atMaximum', words: `${input.occupied} of ${input.maximum} places are taken: nothing starts.` }
  if (input.minimum - input.working <= 0) return { start: [], idle: 'atMinimum', words: `${band}: nothing to start.` }
  if (startable.length === 0) {
    // An item this board may start but no person asked for waits on somebody, and says so; one this board may never start
    // (an imported or tracker-synced item) is not waiting on a person at all.
    const askable = input.items.filter(item => onBoard(item) && !askedFor(item)).length

    return askable > 0
      ? { start: [], idle: 'blocked', words: `${askable} ready items, none asked for by a person: they wait for a start by hand.` }
      : { start: [], idle: 'emptyQueue', words: 'No ready item this board may start: nothing starts.' }
  }

  // The places left under the maximum are the third cap: the minimum may ask for more than the band can hold, and a
  // start that took them would bring `occupied` past the ceiling every other surface enforces.
  const places = input.maximum === null ? startable.length : Math.max(0, input.maximum - input.occupied)
  const start = startable.slice(0, Math.max(0, Math.min(input.minimum - input.working, places, input.cap)))

  return { start: start.map(item => item.id), idle: 'none', words: `Starting ${start.length} of ${startable.length} asked-for items (${band}).` }
}

/**
 * The pool in one read-only operation: counts, limits, load and queue in; how many to start, the reason word and the
 * reason line out. `delegation.fill` reads the counts and the queue, then starts what this answers, so the arithmetic and
 * its words live in one place and every surface reads the same decision.
 */
export const runsPool = defineOperation({
  id: 'runs.pool',
  kind: 'query',
  description:
    'The pool’s one decision, read-only: which ready items to start, by id and in the order they were given, so the working turns stay between a minimum and a maximum — never past the places the maximum leaves — with the reason word and line when none start. Nothing is started or written. A count that could not be read starts nothing and says so. The minimum starts only what a person asked for; a call somebody made starts any item this board may start.',
  input: PoolInput,
  output: Schema.Struct({ start: Schema.Array(Schema.String), idle: PoolIdle, words: Schema.String }),
  error: RunError,
})
