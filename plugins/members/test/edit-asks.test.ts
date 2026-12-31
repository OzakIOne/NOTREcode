import { assert, describe, it } from '@effect/vitest'
import type { ShareRequest } from '../src/contracts.ts'
import { editAskRule } from '../src/edit-asks.ts'

const hour = 60 * 60_000
const day = 24 * hour
const start = 1_700_000_000_000

let next = 0
const ask = (fields: Partial<ShareRequest> & Pick<ShareRequest, 'createdAt'>): ShareRequest => ({
  id: `mr_${(next += 1)}`,
  thread: 'login',
  kind: 'write',
  minutes: 7 * 24 * 60,
  note: null,
  createdBy: 'bob',
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  until: null,
  ...fields,
})
const refused = (createdAt: number, decidedAt: number) => ask({ createdAt, status: 'denied', decidedBy: 'alice', decidedAt })

const rule = (rows: ReadonlyArray<ShareRequest>, now: number, person = 'bob') =>
  editAskRule({
    person,
    onThread: rows.filter(row => row.thread === 'login'),
    byPerson: rows.filter(row => row.createdBy === person),
    now,
  })

describe('the next ask to edit', () => {
  it('returns the ask that waits, until its week is over', () => {
    const waiting = ask({ createdAt: start })
    const early = rule([waiting], start + 6 * day)
    assert.strictEqual(early._tag === 'Waiting' && early.request.id, waiting.id)
    assert.strictEqual(rule([waiting], start + 7 * day)._tag, 'Ask', 'an ask nobody answered in a week no longer waits')
  })

  it('waits a day after a refusal and names the time to ask again', () => {
    const rows = [refused(start, start + hour)]
    const soon = rule(rows, start + 2 * hour)
    assert.strictEqual(soon._tag, 'Refused')
    if (soon._tag === 'Refused') assert.include(soon.hint, `from ${new Date(start + hour + day).toISOString().slice(0, 16).replace('T', ' ')} UTC`)
    assert.strictEqual(rule(rows, start + hour + day)._tag, 'Ask', 'a day after the refusal the person may ask again')
  })

  it('stops after two refusals in a row, and an allow in between starts the count again', () => {
    const twice = [refused(start, start + hour), refused(start + 2 * day, start + 2 * day + hour)]
    const stopped = rule(twice, start + 30 * day)
    assert.strictEqual(stopped._tag, 'Refused', 'two refusals stop the asks, however long ago')
    if (stopped._tag === 'Refused') assert.include(stopped.hint, 'share it with you directly', 'the next step is a direct share')

    const allowedBetween = [
      refused(start, start + hour),
      ask({ createdAt: start + 2 * day, status: 'allowed', decidedBy: 'alice', decidedAt: start + 2 * day, until: start + 9 * day }),
      refused(start + 10 * day, start + 10 * day + hour),
    ]
    assert.strictEqual(rule(allowedBetween, start + 12 * day)._tag, 'Ask', 'only the refusals since the last allow count')
    assert.strictEqual(rule(twice, start + 30 * day, 'carol')._tag, 'Ask', 'bob’s refusals never stop carol')
  })

  it('caps one person at five asks a day across threads', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].map((thread, index) => ask({ thread, createdAt: start + index * hour }))
    const capped = rule(five, start + 5 * hour)
    assert.strictEqual(capped._tag, 'Refused')
    if (capped._tag === 'Refused') assert.include(capped.hint, 'five times in a day')
    assert.strictEqual(rule(five, start + day)._tag, 'Ask', 'a day after the first of the five, one more ask fits')
  })

  it('caps one thread at ten asks that wait', () => {
    const ten = Array.from({ length: 10 }, (_, index) => ask({ createdBy: `p${index}`, createdAt: start }))
    const full = rule(ten, start + hour)
    assert.strictEqual(full._tag, 'Refused')
    if (full._tag === 'Refused') assert.include(full.hint, 'Ten asks to edit already wait')
    const answered = ten.map((row, index) => (index === 0 ? { ...row, status: 'denied' as const, decidedAt: start } : row))
    assert.strictEqual(rule(answered, start + hour)._tag, 'Ask', 'once one is answered, there is room again')
  })
})
