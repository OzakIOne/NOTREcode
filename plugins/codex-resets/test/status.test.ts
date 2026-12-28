import { expect, it } from '@effect/vitest'
import fixture from './status.json' with { type: 'json' }
import { ResetStatus } from '../src/status.ts'

it('only lifts a maximum during a regular announcement and tracks moves and expiry', () => {
  const data = ResetStatus.decode(fixture).data
  const reset = data.scheduled_reset!
  const at = Date.parse(reset.scheduled_for)
  const moved = { ...reset, scheduled_for: new Date(at + 60000).toISOString() }
  expect(ResetStatus.change(null, reset, at - 1)).toBe('announced')
  expect(ResetStatus.change(reset, moved, at - 1)).toBe('moved')
  expect(ResetStatus.change(reset, null, at)).toBe('passed')
  expect(ResetStatus.liftsMaximum(reset, at - 1, 12)).toBe(true)
  expect(ResetStatus.liftsMaximum(reset, at, 12)).toBe(false)
  expect(ResetStatus.liftsMaximum(reset, at - 43200001, 12)).toBe(false)
  expect(ResetStatus.liftsMaximum({ ...reset, reset_type: 'banked' }, at - 1, 12)).toBe(false)
  expect(ResetStatus.liftsMaximum(null, at - 1, 12)).toBe(false)
  expect(() => ResetStatus.decode({ data: {} })).toThrow()
})
