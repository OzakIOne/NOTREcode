// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { makeSteerOutbox } from '../src/ui/steer-outbox.ts'
import { SteerInput } from '../src/ui/thread-view-part.ts'

const owner = { person: 'sam', threadId: 'thread', runId: 'turn' }
const receipt = { thread: owner.threadId, author: { id: owner.person }, correlationId: 'press' }
const input: typeof SteerInput.Type = {
  threadId: owner.threadId,
  runId: owner.runId,
  correlationId: 'press',
  mode: 'now',
  text: 'Read this',
  files: [{ name: 'shot.png', mediaType: 'image/png', size: 3, dataUrl: 'data:image/png;base64,AAAA', imageRef: '@Image1' }],
  annotations: ['second', 'first'],
  claim: { draftId: 'draft', seq: 4, text: 'Read this' },
}
const immediate = { input, order: 0, state: 'sending' } as const

describe('steers kept across reloads', () => {
  beforeEach(() => globalThis.localStorage.clear())

  it('restores both presses in press order even at the same timestamp and leaves unresolved work alone', () => {
    const box = makeSteerOutbox(SteerInput)
    const waiting = { input: { ...input, correlationId: 'later', mode: 'next-step' }, order: 1, state: 'waiting' } as const
    box.keep(owner.person, waiting, 10)
    box.keep(owner.person, immediate, 10)
    const fresh = makeSteerOutbox(SteerInput)
    const first = { ...immediate, at: 10 }
    const second = { ...waiting, at: 10 }
    const expected = [first, second]
    assert.deepStrictEqual(fresh.read(owner), expected)
    assert.deepStrictEqual(fresh.reconcile(owner, []), [])
    assert.deepStrictEqual(fresh.reconcile(owner, [{ ...receipt, correlationId: 'later' }]), [])
    assert.deepStrictEqual(fresh.read(owner), expected)
    assert.deepStrictEqual(fresh.reconcile(owner, [receipt, receipt]), [first])
    assert.deepStrictEqual(fresh.reconcile(owner, [receipt]), [])
    assert.deepStrictEqual(fresh.read(owner), [second])
  })

  it('isolates identical keys across people, threads and turns and ignores unrelated messages', () => {
    const box = makeSteerOutbox(SteerInput)
    const others = [
      { ...owner, person: 'lee' },
      { ...owner, threadId: 'elsewhere' },
      { ...owner, runId: 'next' },
    ]
    for (const { person, threadId, runId } of [owner, ...others]) {
      box.keep(person, { ...immediate, input: { ...input, threadId, runId } }, 1)
    }
    assert.deepStrictEqual(
      box.reconcile(owner, [
        { ...receipt, author: { id: 'lee' } },
        { ...receipt, thread: 'elsewhere' },
      ]),
      [],
    )
    assert.lengthOf(box.reconcile(owner, [receipt]), 1)
    for (const other of others) assert.lengthOf(box.read(other), 1)
  })

  it('assigns a key once and carries it into the first known turn only on explicit dispatch', () => {
    const box = makeSteerOutbox(SteerInput)
    const pending = { ...owner, runId: '' }
    const saved = box.keep(owner.person, { input: { ...input, correlationId: '', runId: '' }, order: 2, state: 'waiting' }, 12)
    const key = saved.input.correlationId
    assert.isNotEmpty(key)
    assert.deepStrictEqual(box.read(owner), [])
    assert.strictEqual(box.started(pending, key, owner.runId)?.input.correlationId, key)
    assert.deepStrictEqual(box.read(pending), [])
    assert.isUndefined(box.started(pending, key, owner.runId))
    assert.lengthOf(box.reconcile(owner, [{ ...receipt, correlationId: key }]), 1)
  })
})
