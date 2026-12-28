import { assert, describe, it } from '@effect/vitest'
import { keepTail } from '../src/child.ts'
import { helperReplyOf, makeLinePump, maxLineBytes, refuseLine, requestLine, signedRequestOf, windowAnswerOf } from '../src/protocol.ts'
import { Base64 } from 'effect/encoding'
import { Option } from 'effect'
import { signedRequest } from './harness.ts'

/** The five lines the helper speaks, and the two the window answers, checked field by field: these are the wire. */
describe('the helper protocol', () => {
  it('writes the request in the helper’s order of keys, with the reason last', () => {
    assert.strictEqual(
      requestLine({ service: 'nginx.service', reason: 'the deploy needs it' }),
      '{"v":1,"op":"request","kind":"systemctl-restart","unit":"nginx.service","reason":"the deploy needs it"}',
    )
  })

  it('reads the bytes the helper signed: its arguments in order, its number and its 120 seconds', () => {
    const signed = signedRequestOf(signedRequest({ machine: 'box', service: 'nginx.service' }))
    assert.isTrue(Option.isSome(signed))
    assert.deepStrictEqual(Option.getOrThrow(signed).arguments, ['/usr/bin/systemctl', '--no-ask-password', '--no-pager', 'restart', '--', 'nginx.service'])
    assert.strictEqual(Option.getOrThrow(signed).machine, 'box')
    assert.strictEqual(Option.getOrThrow(signed).seconds, 120)
    assert.strictEqual(Option.getOrThrow(signed).number.length, 64)
  })

  it('refuses a signed request with a line name it does not know', () => {
    const unknown = Base64.encode(
      `${['notrecode-approved-command 1', 'machine: box', 'run-as: root', 'argument: x', `number: ${'ab'.repeat(32)}`, 'seconds: 120', 'extra: line'].join('\n')}\n`,
    )
    assert.isTrue(Option.isNone(signedRequestOf(unknown)))
  })

  it('reads none of the bytes when the header, the run-as line or the number is not the helper’s', () => {
    const header = Base64.encode(
      `${['notrecode-approved-command 2', 'machine: box', 'run-as: root', 'argument: x', `number: ${'ab'.repeat(32)}`, 'seconds: 120'].join('\n')}\n`,
    )
    const runAs = Base64.encode(
      `${['notrecode-approved-command 1', 'machine: box', 'run-as: someone', 'argument: x', `number: ${'ab'.repeat(32)}`, 'seconds: 120'].join('\n')}\n`,
    )
    const number = Base64.encode(
      `${['notrecode-approved-command 1', 'machine: box', 'run-as: root', 'argument: x', 'number: short', 'seconds: 120'].join('\n')}\n`,
    )
    const noArguments = Base64.encode(
      `${['notrecode-approved-command 1', 'machine: box', 'run-as: root', `number: ${'ab'.repeat(32)}`, 'seconds: 120'].join('\n')}\n`,
    )
    for (const text of [header, runAs, number, noArguments, 'not base64 at all!!']) {
      assert.isTrue(Option.isNone(signedRequestOf(text)), text.slice(0, 40))
    }
  })

  it('accepts exactly the five helper answers, each with exactly its own fields', () => {
    const answers = [
      '{"op":"started"}',
      '{"op":"output","text":"ok"}',
      '{"op":"exit","code":0}',
      '{"op":"refused","code":"declined","message":"nothing ran"}',
      '{"op":"pending","request":"eA==","helperSignature":"eA==","reason":"why"}',
    ]
    for (const answer of answers) assert.isTrue(Option.isSome(helperReplyOf(answer)), answer)

    const refused = [
      '{"op":"started","extra":1}',
      '{"op":"unknown"}',
      '{"op":"exit","code":"0"}',
      '{"op":"refused","code":"declined"}',
      '{"op":"pending","request":"eA==","helperSignature":"eA==","reason":"why","extra":null}',
      'not json',
      '[]',
    ]
    for (const answer of refused) assert.isTrue(Option.isNone(helperReplyOf(answer)), answer)
  })

  it('accepts exactly the two answers the window gives', () => {
    assert.strictEqual(Option.getOrThrow(windowAnswerOf('{"op":"refuse"}')).op, 'refuse')
    assert.strictEqual(Option.getOrThrow(windowAnswerOf('{"op":"approve","signature":"c2ln"}')).op, 'approve')
    for (const answer of ['{"op":"approve"}', '{"op":"refuse","signature":"c2ln"}', '{"op":"approve","signature":"c2ln","extra":1}', 'nope']) {
      assert.isTrue(Option.isNone(windowAnswerOf(answer)), answer)
    }
    assert.strictEqual(refuseLine, '{"op":"refuse"}')
  })
})

describe('lines and output', () => {
  it('splits lines across chunks and keeps the end of a line that is not finished', () => {
    const pump = makeLinePump()
    const encoder = new TextEncoder()
    assert.deepStrictEqual(pump.push(encoder.encode('{"op":"sta')), [])
    assert.deepStrictEqual(pump.push(encoder.encode('rted"}\n{"op":"exit","code":0}\n')), ['{"op":"started"}', '{"op":"exit","code":0}'])
    assert.deepStrictEqual(pump.push(encoder.encode('{"op":"out')), [])
    assert.deepStrictEqual(pump.push(encoder.encode('put","text":"x"}\n')), ['{"op":"output","text":"x"}'])
    assert.isFalse(pump.tooLong())
  })

  it('counts a line in bytes and reports one over 64 KiB instead of decoding it', () => {
    const pump = makeLinePump()
    const encoder = new TextEncoder()
    assert.deepStrictEqual(pump.push(encoder.encode(`${'x'.repeat(maxLineBytes)}\n`)), ['x'.repeat(maxLineBytes)])
    assert.isFalse(pump.tooLong())
    // One byte more than 64 KiB: the line is refused, not truncated.
    assert.deepStrictEqual(pump.push(encoder.encode(`${'x'.repeat(maxLineBytes + 1)}\n`)), [])
    assert.isTrue(pump.tooLong())
  })

  it('keeps the last 64 KiB of the output and says when it cut one', () => {
    const short = keepTail('hello', 1024)
    assert.deepStrictEqual(short, { text: 'hello', dropped: false })
    const long = keepTail(`${'a'.repeat(2000)}end`, 1024)
    assert.isTrue(long.dropped)
    assert.isTrue(long.text.endsWith('end'))
    assert.isAtMost(new TextEncoder().encode(long.text).length, 1024)
    // A character that does not fit is dropped whole, never cut in half.
    const bytes = keepTail(`${'é'.repeat(2000)}`, 1000)
    assert.isTrue(bytes.dropped)
    assert.isFalse(bytes.text.includes('\uFFFD'))
  })
})
