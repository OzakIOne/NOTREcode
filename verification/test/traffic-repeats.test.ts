import { assert, describe, it } from '@effect/vitest'
import { Effect, type Schema } from 'effect'
import { SocketRepeats, type SocketMessage } from '../src/traffic/repeats.ts'

const thread = '11111111-2222-4333-8444-555555555555'

const sent = (atMs: number, frame: Schema.Json): SocketMessage => ({ atMs, direction: 'sent', payload: JSON.stringify(frame) })
const received = (atMs: number, ...frames: ReadonlyArray<Schema.Json>): SocketMessage => ({
  atMs,
  direction: 'received',
  payload: frames.map(frame => JSON.stringify(frame)).join('\n'),
})
const read = (id: string, operation: string, input: Schema.JsonObject) => ({ _tag: 'Invoke', id, operation, input })

/** A page that asks one thread's name twice in one joined message, gets both answers in one message, then is told a third read did not change. */
const twice = [
  sent(1000, {
    _tag: 'Joined',
    id: 'j1',
    calls: [read('r1', 'threads.get', { thread }), read('r2', 'threads.get', { thread }), read('r3', 'agents.list', {})],
  }),
  received(1020, { _tag: 'Result', id: 'r1', output: { name: 'one' } }, { _tag: 'Result', id: 'r2', output: { name: 'one' } }),
  received(1030, { _tag: 'NotModified', id: 'r3', etag: 'e' }),
]

const rowOf = (report: ReturnType<ReturnType<typeof SocketRepeats.counter>['take']>, operation: string) =>
  report.operations.find(row => row.operation === operation)

describe('socket repeats', () => {
  it('counts the same call and the same answer again inside joined messages, and the ids sent twice', () => {
    const page = SocketRepeats.counter()
    for (const message of twice) page.add(message)
    const report = page.take()

    assert.deepInclude(report, { calls: 3, sameCalls: 1, sameAnswers: 1, notModified: 1, refused: 0, messagesSent: 1, messagesReceived: 2 })
    assert.strictEqual(report.repeatedIdBytes, thread.length)
    assert.deepInclude(rowOf(report, 'threads.get'), { calls: 2, inputs: 1, waitMs: 40, askedAtMs: [0, 0] })
  })

  it('knows an answer from before the case after a reload, and starts the call numbers again', () => {
    const page = SocketRepeats.counter()
    for (const message of twice) page.add(message)
    page.take()
    page.add(sent(5000, { _tag: 'Hello', token: 'not kept' }))
    page.add(received(5010, { _tag: 'Result', id: 'r1', output: { name: 'one' } }))
    page.add(sent(5020, read('r1', 'threads.get', { thread })))
    page.add(received(5030, { _tag: 'Result', id: 'r1', output: { name: 'one' } }))
    page.add(sent(5040, read('r2', 'threads.access', { thread })))
    page.add(received(5050, { _tag: 'Failure', id: 'r2', error: { _tag: 'ResolutionError' } }))
    const report = page.take()

    assert.deepInclude(report, { calls: 2, sameCalls: 0, sameAnswers: 1, refused: 1 })
    assert.notInclude(SocketRepeats.render('reload', report), 'not kept')
  })

  it.effect('reads the messages of a HAR export in time order, from Chrome in seconds or Playwright in milliseconds', () =>
    Effect.gen(function* () {
      const har = (scale: number) =>
        JSON.stringify({
          log: {
            entries: [
              { request: {} },
              {
                _webSocketMessages: [
                  { type: 'receive', time: 1_798_000_001 * scale, opcode: 1, data: 'b' },
                  { type: 'send', time: 1_798_000_000 * scale, opcode: 1, data: 'a' },
                  { type: 'send', time: 1_798_000_002 * scale, opcode: 2, data: 'AA==' },
                ],
              },
            ],
          },
        })
      const chrome = yield* SocketRepeats.messagesOfHar(har(1))
      assert.deepStrictEqual(
        chrome.map(message => [message.atMs, message.direction, message.payload]),
        [
          [1_798_000_000_000, 'sent', 'a'],
          [1_798_000_001_000, 'received', 'b'],
        ],
      )
      assert.deepStrictEqual(yield* SocketRepeats.messagesOfHar(har(1000)), chrome)
    }),
  )
})
