import { expect, it } from '@effect/vitest'
import { type Look, ResetRule } from '../src/rule.ts'

const minute = 60000
const hour = 60 * minute
const week = (usedPercent: number, refillsAt = 48 * hour) => ({ usedPercent, refillsAt })
const reset = (credit: string, expiresAt: number | null = null, tried = false) => ({ credit, expiresAt, tried })
const base: Look = {
  now: 0,
  minutes: 5,
  limit: 100,
  week: week(100),
  refusedUntil: null,
  news: 'none',
  awaitingDrop: false,
  resets: [reset('dated', 72 * hour), reset('undated')],
}
const soon = [reset('soon', 5 * minute), reset('later', 72 * hour)]

it.each<[string, Partial<Look>, string]>([
  ['the week is used up', {}, 'week dated'],
  ['99 % is not used up', { week: week(99) }, 'not used up'],
  ['99 % that Codex refuses until the end of the week is', { week: week(99), refusedUntil: 48 * hour }, 'week dated'],
  ['a refusal of the 5-hour window is not', { week: week(99), refusedUntil: 5 * hour }, 'not used up'],
  ['a refusal at 98 % is not', { week: week(98), refusedUntil: 48 * hour }, 'not used up'],
  ["the account's own maximum of 40 % is reached", { limit: 40, week: week(40) }, 'week dated'],
  ['it is passed a little', { limit: 40, week: week(43) }, 'week dated'],
  ['it is not reached', { limit: 40, week: week(39) }, 'not used up'],
  ['a maximum of 0 % never uses one', { limit: 0, week: week(0) }, 'not used up'],
  ['the usage is unknown', { week: null }, 'usage unknown'],
  ['a free reset is announced', { news: 'announced' }, 'reset announced'],
  ['the announcements are unknown', { news: 'unknown' }, 'announcements unknown'],
  ['the week refills in 12 hours', { week: week(100, 12 * hour) }, 'refill near'],
  ['the week refills a little later', { week: week(100, 12 * hour + 1) }, 'week dated'],
  ['one was used and the old usage still shows', { awaitingDrop: true }, 'already used'],
  ['5 minutes before the expiry, nothing used', { resets: soon, week: week(0) }, 'expiry soon'],
  ['a moment earlier', { resets: [reset('soon', 5 * minute + 1)], week: week(0) }, 'not used up'],
  ['15 minutes before, when 15 is set', { resets: [reset('soon', 15 * minute)], week: week(0), minutes: 15 }, 'expiry soon'],
  ['the expiry comes while a free reset is announced', { resets: soon, news: 'announced' }, 'expiry soon'],
  ['the expiry comes while the refill is near', { resets: soon, week: week(100, hour) }, 'expiry soon'],
  ['the expiry comes with unknown usage and announcements', { resets: soon, week: null, news: 'unknown' }, 'expiry soon'],
  ['the expiry comes while one was just used', { resets: soon, awaitingDrop: true }, 'expiry soon'],
  ['it has expired already', { resets: [reset('gone', 0)] }, 'no reset'],
  ['the first one was tried', { resets: [reset('soon', 5 * minute, true), reset('later', 72 * hour)] }, 'week later'],
  ['no date is known and the week is not used up', { resets: [reset('undated')], week: week(80) }, 'not used up'],
  ['no date is known and the week is used up', { resets: [reset('undated')] }, 'week undated'],
  ['there is no reset', { resets: [] }, 'no reset'],
])('%s', (_, change, expected) => {
  const { use, why } = ResetRule.decide({ ...base, ...change })
  expect(use ? `${why} ${use.credit}` : why).toBe(expected)
})
