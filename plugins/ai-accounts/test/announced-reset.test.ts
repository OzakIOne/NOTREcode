import { expect, it } from '@effect/vitest'
import { PlanGuard } from '../src/plan-guard.ts'

it('only a current regular announcement can release an opted-in Codex maximum', () => {
  const now = 100000000
  const announcement = { kind: 'regular' as const, at: now + 1000, startsAt: now - 1000, validUntil: now + 5000, missed: 0 }
  const account = { kind: 'codex' as const, maximums: { weekly: 40 }, allowExtraUsage: false, useFullyBeforeAnnouncedReset: true, announcement }
  const quota = {
    checkedAt: now,
    extraUsage: null,
    windows: [{ kind: 'weekly' as const, label: 'Week', id: 'week', usedPercent: 70, windowMinutes: 10080, resetsAt: now + 99999 }],
  }
  const check = (change: Partial<typeof announcement> = {}, enabled = true) =>
    PlanGuard.verdict({
      account: { ...account, useFullyBeforeAnnouncedReset: enabled, announcement: { ...announcement, ...change } },
      now,
      quota,
      stopBefore: 1,
    })._tag
  expect(check()).toBe('clear')
  expect(check({ missed: 1 })).toBe('clear')
  expect(check({ missed: 2 })).toBe('maximum')
  expect(check({ validUntil: now })).toBe('maximum')
  expect(check({ at: now })).toBe('maximum')
  expect(check({ startsAt: now + 1 })).toBe('maximum')
  expect(check({}, false)).toBe('maximum')
  for (const kind of ['forecast', 'banked'] as const) {
    expect(PlanGuard.verdict({ account: { ...account, announcement: { ...announcement, kind } }, now, quota, stopBefore: 1 })._tag).toBe('maximum')
  }
})
