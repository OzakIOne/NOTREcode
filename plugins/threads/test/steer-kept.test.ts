// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { openThread, SteerInput, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '../src/ui/thread-view-part.ts'

const open = (me = 'alice', thread = 't1') => openThread({ ...ThreadViewPart.init().model, me }, thread, 'Login', undefined)
const running = () => ({ ...open(), busy: true, runId: 'turn', draft: 'Check the login' })
const update = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message)
const commands = (step: ReturnType<typeof update>) =>
  step.commands.flatMap(command => (command.name === 'SteerTurn' && command._tag !== 'Interrupt' ? [Schema.decodeUnknownSync(SteerInput)(command.args)] : []))
const received = (model: ThreadViewModel, correlationId: string, person = 'alice') =>
  update(
    model,
    ThreadViewMessage.ReceivedMessages({
      event: {
        _tag: 'Delta',
        cursor: 1,
        message: {
          id: 'm1',
          thread: 't1',
          seq: 1,
          author: { id: person, kind: 'human', installation: null },
          onBehalfOf: null,
          parts: [{ _tag: 'Text', text: 'Check the login' }],
          correlationId,
          at: 1,
        },
      },
    }),
  )

describe('steering a running turn across a reload', () => {
  beforeEach(() => globalThis.localStorage.clear())

  it('keeps both presses in order without dispatching from recovery or replacing a newer draft', () => {
    const picture = { name: 'login.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,AAAA', size: 3, imageRef: '@Image1' }
    const first = update(
      { ...running(), pending: [picture], sendable: [{ threadId: 't1', item: 'notes', ids: ['a2', 'a1'] }] },
      ThreadViewMessage.Submitted({ correlationId: 'original' }),
    )
    assert.strictEqual(commands(first)[0]?.correlationId, 'original')
    const waiting = update({ ...first.model, draft: 'And the tests' }, ThreadViewMessage.SubmittedNow())
    assert.isEmpty(commands(waiting))
    const key = waiting.model.waitingSteers[0]?.correlationId ?? ''
    assert.isNotEmpty(key)
    update(waiting.model, ThreadViewMessage.UpdatedDraft({ value: 'Newer draft' }))
    assert.isEmpty(open('bob').recoveredSteers)
    assert.isEmpty(open('alice', 't2').recoveredSteers)
    const page = open()
    assert.deepStrictEqual(
      page.recoveredSteers.map(entry => entry.input),
      [...commands(first), ...waiting.model.waitingSteers],
    )
    assert.deepStrictEqual(page.recoveredSteers[0]?.input.files, [picture])
    assert.deepStrictEqual(page.recoveredSteers[0]?.input.annotations, ['a2', 'a1'])
    assert.isEmpty(page.waitingSteers)
    const changed = update(page, ThreadViewMessage.StartedRun({ runId: 'different' }))
    assert.isEmpty(commands(changed))
    const arrived = received(changed.model, 'original')
    assert.isEmpty(commands(arrived))
    assert.strictEqual(arrived.model.draft, 'Newer draft')
    assert.deepStrictEqual(
      arrived.model.recoveredSteers.map(entry => entry.input.correlationId),
      [key],
    )
    assert.deepStrictEqual(received(arrived.model, 'original').model.recoveredSteers, open().recoveredSteers)
  })

  it('a transcript receipt beats a late failed reply and another person cannot confirm the press', () => {
    const first = update(running(), ThreadViewMessage.SubmittedNow())
    const key = commands(first)[0]?.correlationId ?? ''
    assert.isNotEmpty(key)
    received(first.model, key, 'bob')
    assert.lengthOf(open().recoveredSteers, 1)
    const arrived = received({ ...first.model, draft: 'Keep this' }, key)
    assert.isEmpty(open().recoveredSteers)
    const failed = update(arrived.model, ThreadViewMessage.SteerFailed({ message: 'Disconnected' }))
    assert.strictEqual(failed.model.draft, 'Keep this')
    assert.isEmpty(commands(failed))
  })

  it('dispatches a live waiting press under its original key and retires it on acknowledgement', () => {
    const first = update(running(), ThreadViewMessage.SubmittedNow())
    const held = update({ ...first.model, draft: 'Second' }, ThreadViewMessage.SubmittedNow())
    const ack = ThreadViewMessage.Steered({ runId: 'turn', delivered: 'next-step', messageId: 'm1', mode: 'now' })
    const second = update(held.model, ack)
    assert.deepStrictEqual(commands(second), held.model.waitingSteers)
    assert.deepStrictEqual(
      open().recoveredSteers.map(entry => entry.state),
      ['sending'],
    )
    update(second.model, ThreadViewMessage.Steered({ runId: 'turn', delivered: 'queued', messageId: '', mode: 'now' }))
    assert.isEmpty(open().recoveredSteers)
  })

  it('never sends the waiting press into a replacement turn', () => {
    const first = update(running(), ThreadViewMessage.SubmittedNow())
    const held = update({ ...first.model, draft: 'For the first turn' }, ThreadViewMessage.SubmittedNow())
    const changed = update(
      { ...held.model, draft: 'Newer draft' },
      ThreadViewMessage.Steered({ runId: 'replacement', delivered: 'new-run', messageId: 'm1', mode: 'now' }),
    )
    assert.isEmpty(commands(changed))
    assert.include(changed.model.draft, 'Newer draft')
    assert.include(changed.model.draft, 'For the first turn')
  })
})
