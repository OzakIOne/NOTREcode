import { SqliteClient } from '@effect/sql-sqlite-node'
import { expect, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { makeSaved, type ResetSession, type Seen } from '../src/saved.ts'

const signIn = { account: 'emi', identity: 'signed-in' }
const target = { ...signIn, credit: 'a7' }
const on = { ...signIn, enabled: true, minutes: 5 } as const
const quiet: Seen = { limit: 100, refusedUntil: null, news: 'none' }
const credit = (id: string, expiresAt: number | null = null) => ({ id, status: 'available', resetType: 'codexRateLimits', expiresAt })
const answer = (usedPercent = 100, credits: ReadonlyArray<ReturnType<typeof credit>> = [credit('a7'), credit('b8')]) => ({
  accountId: signIn.identity,
  rateLimits: { limitId: 'codex', primary: null, secondary: { windowDurationMins: 10080, usedPercent, resetsAt: 500000 } },
  rateLimitResetCredits: { availableCount: credits.length, credits },
})
/** Codex in memory: says what it is told to say and records every reset it is asked to use. */
const codex = (outcome: string | null = 'reset') => {
  const sent: string[] = []
  const session = (reading: Schema.Json): ResetSession => ({
    read: Effect.succeed(reading),
    consume: ({ creditId }) =>
      Effect.suspend(() => {
        sent.push(creditId)
        return outcome === null ? Effect.fail('lost reply') : Effect.succeed({ outcome })
      }),
  })

  return { sent, session }
}
const switchedOn = Effect.gen(function* () {
  const store = yield* makeSaved
  yield* store.configure(on, true)
  const [rule] = yield* store.automatic
  if (!rule) throw new Error('The switch is off')

  return { store, rule }
})
const database = SqliteClient.layer({ filename: ':memory:' })

it.effect('is off until a person switches it on, and off again takes effect at once', () =>
  Effect.gen(function* () {
    const store = yield* makeSaved
    const { sent, session } = codex()
    expect(yield* store.card(signIn.account, session(answer()), 'none')).toMatchObject({ automatic: false, minutes: 5 })
    expect(yield* store.configure(on, false)).toBe(false)
    expect(yield* store.automatic).toEqual([])
    yield* store.configure({ ...on, minutes: 15 }, true)
    expect(yield* store.card(signIn.account, session(answer()), 'none')).toMatchObject({ automatic: true, minutes: 15 })
    const [rule] = yield* store.automatic
    if (!rule) throw new Error('The switch is off')
    expect(yield* store.configure({ ...on, enabled: false }, false)).toBe(false)
    expect(yield* store.automatic).toHaveLength(1)
    yield* store.configure({ ...on, enabled: false }, true)
    // The look began before the switch went off.
    expect((yield* store.look(rule, session(answer()), quiet)).used).toBeNull()
    expect(sent).toEqual([])
  }).pipe(Effect.provide(database)),
)

it.effect('one used-up week uses one reset, and the next one only after the usage was seen lower', () =>
  Effect.gen(function* () {
    const { store, rule } = yield* switchedOn
    const { sent, session } = codex()
    expect(yield* store.look(rule, session(answer()), quiet)).toEqual({ used: { why: 'week', left: 1 }, dropped: false })
    const rest = [credit('b8')]
    expect((yield* store.look(rule, session(answer(100, rest)), quiet)).used).toBeNull()
    expect(sent).toEqual(['a7'])
    expect(yield* store.look(rule, session(answer(0, rest)), quiet)).toEqual({ used: null, dropped: true })
    expect((yield* store.look(rule, session(answer(100, rest)), quiet)).used).toEqual({ why: 'week', left: 0 })
    expect(sent).toEqual(['a7', 'b8'])
  }).pipe(Effect.provide(database)),
)

it.effect('two looks at once and a lost reply send one reset, never again, also after a restart', () =>
  Effect.gen(function* () {
    const { store, rule } = yield* switchedOn
    const { sent, session } = codex(null)
    const look = store.look(rule, session(answer()), quiet).pipe(Effect.ignore)
    yield* Effect.all([look, look], { concurrency: 2 })
    yield* (yield* makeSaved).look(rule, session(answer()), quiet)
    expect(sent).toEqual(['a7'])
    expect(yield* store.status(target)).toBe('Codex did not confirm. Check in Codex; nothing is tried again.')
    // The answer may still be on its way in the first half minute.
    expect(yield* store.unresolved).toEqual([])
    yield* TestClock.adjust('30 seconds')
    expect(yield* store.unresolved).toHaveLength(1)
    // A person cannot send it again either, nor another one while that is open.
    const unknown = { left: null, answer: 'Codex did not confirm. Check in Codex; nothing is tried again.' }
    expect(yield* store.use(target, session(answer()))).toEqual(unknown)
    expect(yield* store.use({ ...target, credit: 'b8' }, session(answer()))).toEqual(unknown)
    expect(sent).toEqual(['a7'])
    expect((yield* store.card(signIn.account, session(answer()), 'none')).next?.credit).toBe('b8')
  }).pipe(Effect.provide(database)),
)

it.effect('the expiry is used with an unreadable week, for the sign-in it was switched on for', () =>
  Effect.gen(function* () {
    const { store, rule } = yield* switchedOn
    const { sent, session } = codex()
    const reading = { ...answer(0, [credit('undated'), credit('later', 301), credit('first', 300)]), rateLimits: 'a new shape' }
    expect((yield* store.look(rule, session({ ...reading, accountId: 'other' }), quiet)).used).toBeNull()
    expect((yield* store.look(rule, session(reading), { ...quiet, news: 'unknown' })).used).toEqual({ why: 'expiry', left: 2 })
    expect(sent).toEqual(['first'])
  }).pipe(Effect.provide(database)),
)

it.effect('an agent can only ask; a person is told what speaks against it and decides', () =>
  Effect.gen(function* () {
    const store = yield* makeSaved
    const { sent, session } = codex()
    expect(yield* store.request(target)).toMatch(/A person decides/)
    expect((yield* store.card(signIn.account, session(answer(10)), 'none')).requested).toBe(true)
    yield* store.cancel(target)
    expect((yield* store.card(signIn.account, session(answer(10)), 'none')).requested).toBe(false)
    yield* store.request(target)
    const caution = (reading: Schema.Json, news: Seen['news']) => Effect.map(store.card(signIn.account, session(reading), news), card => card.caution)
    expect(yield* caution(answer(10), 'announced')).toBe('A free reset is announced. Use a saved one anyway?')
    expect(yield* caution(answer(10), 'unknown')).toMatch(/could not be checked/)
    expect(yield* caution({ ...answer(), rateLimits: null }, 'none')).toMatch(/usage is unknown/)
    expect(yield* caution(answer(10), 'none')).toBeNull()
    const nearly = { ...answer().rateLimits, secondary: { windowDurationMins: 10080, usedPercent: 10, resetsAt: 43200 } }
    expect(yield* caution({ ...answer(), rateLimits: nearly }, 'none')).toMatch(/refills within 12 hours/)
    expect((yield* store.use({ ...target, credit: 'gone' }, session(answer(10)))).answer).toMatch(/no longer listed/)
    expect(sent).toEqual([])
    // Unknown usage, and still the person's own decision.
    expect(yield* store.use(target, session({ ...answer(), rateLimits: null }))).toEqual({ left: 1, answer: 'Reset used.' })
    expect(sent).toEqual(['a7'])
    expect(yield* store.status(target)).toBe('Reset used.')
  }).pipe(Effect.provide(database)),
)

it.effect('lists a count without inventing resets, and leaves out expired and doubled ones', () =>
  Effect.gen(function* () {
    const store = yield* makeSaved
    const { session } = codex()
    const card = (credits: ReadonlyArray<ReturnType<typeof credit>> | null) =>
      store.card(signIn.account, session({ ...answer(), rateLimitResetCredits: { availableCount: 2, credits } }), 'none')
    expect(yield* card(null)).toMatchObject({ availableCount: 2, next: null })
    expect(yield* card([credit('gone', 0), credit('second')])).toMatchObject({ next: { credit: 'second', expiresAt: null } })
    expect(yield* card([credit('same', 1), credit('same', 2)])).toMatchObject({ next: null })
  }).pipe(Effect.provide(database)),
)
