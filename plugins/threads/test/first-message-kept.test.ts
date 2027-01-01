// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { Option, Schema } from 'effect'
import type { Message as ThreadMessage } from '../src/contracts.ts'
import { openThread, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '../src/ui/thread-view-part.ts'

/**
 * The message that starts a turn is this browser's until the server confirmed it (owner 2026-12-24: "i have actually no
 * idea if they were properly sent"): a reload keeps it, it says when nobody confirmed it, and it can be sent again, taken
 * back or deleted at any time, and is never posted twice.
 */

type Step = ReturnType<typeof ThreadViewPart.update>
const send = (model: ThreadViewModel, message: ThreadViewMessage): Step => ThreadViewPart.update(model, message)
const names = (step: Step) => step.commands.map(command => (command._tag === 'Interrupt' ? 'Interrupt' : command.name))
/** What a step sends; a message that arrives also has its names and pictures read. */
const sends = (step: Step) => step.commands.filter(command => ['CreateThread', 'SendMessage', 'SteerTurn', 'QueueTurn'].includes(command.name ?? ''))
const Named = Schema.decodeUnknownOption(Schema.Struct({ correlationId: Schema.String }))
const Turn = Schema.decodeUnknownOption(Schema.Struct({ correlationId: Schema.String, posted: Schema.Boolean }))
const keyOf = (step: Step) =>
  step.commands.flatMap(command => (command._tag === 'Interrupt' ? [] : Option.toArray(Named(command.args)))).map(args => args.correlationId)[0] ?? ''

const picture = { name: 'shot.png', mediaType: 'image/png', size: 70, dataUrl: 'data:image/png;base64,AAAA', imageRef: '@Image1' }
const page = () => ThreadViewPart.init().model
const inThread = () => ({ ...openThread(page(), 't1', 'Login', undefined), turnKnown: true })
const pressed = (model: ThreadViewModel, draft = 'fix the login') => send({ ...model, draft }, ThreadViewMessage.Submitted({}))
const late = (step: Step) => send(step.model, ThreadViewMessage.SendLate({ key: step.model.ownSend?.key ?? '' })).model
const rows = (model: ThreadViewModel) => ThreadViewPart.ownQueuing(model).map(entry => [entry.text, entry.state])
const states = (model: ThreadViewModel) => model.queuing.map(entry => entry.state)

/** The server's copy of a message sent under `key`. */
const copy = (key: string, seq = 1): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: 'fix the login' }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: key,
  at: seq,
})
const arrives = (model: ThreadViewModel, key: string) =>
  send(model, ThreadViewMessage.ReceivedMessages({ event: { _tag: 'Delta', message: copy(key), cursor: 1 } }))

beforeEach(() => globalThis.localStorage.clear())

describe('the first message, until the server has it', () => {
  it('is on its thread again after a reload, with its picture, and is asked about before anything is sent', () => {
    const step = send({ ...inThread(), draft: 'look at @Image1', pending: [picture] }, ThreadViewMessage.Submitted({}))
    // The press sends, then lands on the message it will carry (`afterPress`).
    assert.deepStrictEqual(names(step), ['SendMessage', 'LandOnNewest'])
    const reloaded = inThread()
    assert.deepStrictEqual(rows(reloaded), [['look at @Image1', 'checking']])
    assert.deepStrictEqual(reloaded.queuing[0]?.files, [picture])
    assert.strictEqual(reloaded.queuing[0]?.id, keyOf(step))
    assert.strictEqual(reloaded.draft, '')
  })

  it('is let go once the server posted it: a reload finds nothing of it', () => {
    const step = pressed(inThread())
    const posted = send(step.model, ThreadViewMessage.PostedMessage({ key: keyOf(step) })).model
    assert.deepStrictEqual(posted.queuing, [])
    assert.deepStrictEqual(inThread().queuing, [])
  })

  it('of a thread not made yet is back in the box after a reload, and goes again under the same id', () => {
    const step = pressed(page())
    assert.deepStrictEqual(names(step), ['CreateThread', 'LandOnNewest'])
    const reloaded = page()
    assert.strictEqual(reloaded.draft, 'fix the login')
    assert.include(reloaded.notice, 'The server may already have this message')
    assert.strictEqual(keyOf(send(reloaded, ThreadViewMessage.Submitted({}))), keyOf(step))
    assert.notStrictEqual(keyOf(pressed(reloaded, 'fix the login page')), keyOf(step), 'other words are another message')
  })

  it('keeps local picks and files across reloads before creation, including edits under the same retry id', () => {
    const project = '/work/app'
    const reload = (folder = project, key = 'new:app') => openThread(page(), '', '', undefined, folder, key)
    const defaults = (model: ThreadViewModel, vcs: 'git' | 'jj' | null) =>
      send(model, ThreadViewMessage.LoadedStart({ project, host: '', mode: 'folder', base: 'main', vcs })).model
    const pick = (model: ThreadViewModel, base: string, value: string) => {
      const where = send(model, ThreadViewMessage.ChoseWhere({ mode: 'workspace', base })).model
      return send(where, ThreadViewMessage.DraftedSetting({ key: 'demo.tools', value })).model
    }
    const first = pressed({ ...pick(defaults(reload(), 'git'), 'release', 'one'), pending: [picture] }, 'look at @Image1')
    const key = keyOf(first)
    assert.notStrictEqual(key, '')
    const back = reload()
    assert.isNull(back.start.vcs)
    assert.deepStrictEqual(back.drafted, { 'demo.tools': 'one' })
    assert.deepStrictEqual(defaults(back, 'git').start, { mode: 'workspace', base: 'release', host: '', vcs: 'git' })
    pick(back, 'topic', 'two')
    const again = reload()
    assert.deepStrictEqual(again.pending, [picture])
    assert.strictEqual(defaults(again, null).start.mode, 'folder')
    const ready = defaults(again, 'jj')
    const retry = send(ready, ThreadViewMessage.Submitted({}))
    assert.strictEqual(keyOf(retry), key)
    const create = sends(retry).find(command => command.name === 'CreateThread')
    if (create === undefined || create._tag === 'Interrupt') return assert.fail('expected a local CreateThread')
    assert.deepInclude(create.args, {
      project,
      start: { mode: 'workspace', base: 'topic', host: '', vcs: 'jj' },
      settings: { 'demo.tools': 'two' },
      textOnly: false,
    })
    for (const other of [reload('/work/other'), reload(project, 'new:second'), inThread()]) {
      assert.deepStrictEqual(other.drafted, {})
      assert.strictEqual(other.start.base, '')
    }
  })

  it('says it is not confirmed when its answer is late or the connection goes, and Send again keeps its id', () => {
    for (const start of [page(), inThread()]) {
      globalThis.localStorage.clear()
      const step = pressed(start)
      const key = keyOf(step)
      assert.deepStrictEqual(states(step.model), ['sending'])
      const lost = send(step.model, ThreadViewMessage.SendUnanswered({ key })).model
      assert.deepStrictEqual([states(late(step)), states(lost)], [['unconfirmed'], ['unconfirmed']])
      assert.strictEqual(lost.draft, '', 'its words stay on its row')

      const again = send(lost, ThreadViewMessage.QueuedAgain({ id: key }))
      // Send again sends what the press sent, under the same id: only the press itself lands on its message.
      assert.deepStrictEqual(
        [sends(again).map(command => command.name), keyOf(again), states(again.model)],
        [sends(step).map(command => command.name), key, ['sending']],
      )
    }
  })

  it('has its row drawn again when that changes, and not on a keystroke', () => {
    const drawn = (model: ThreadViewModel) => ThreadViewPart.rows(model).flatMap(row => (row._tag === 'User' ? [row.press?.unconfirmed] : []))
    for (const start of [page(), inThread()]) {
      globalThis.localStorage.clear()
      const step = pressed(start)
      assert.deepStrictEqual(drawn(step.model), [false])
      const waited = late(step)
      assert.deepStrictEqual(drawn(waited), [true])
      assert.strictEqual(ThreadViewPart.rows({ ...waited, draft: 'and' }), ThreadViewPart.rows(waited))
      assert.deepStrictEqual(drawn(send(waited, ThreadViewMessage.QueuedAgain({ id: keyOf(step) })).model), [false])
    }
  })

  it('is not called late once it is confirmed', () => {
    const step = pressed(inThread())
    const posted = send(step.model, ThreadViewMessage.PostedMessage({ key: keyOf(step) })).model
    assert.deepStrictEqual(send(posted, ThreadViewMessage.SendLate({ key: keyOf(step) })).model, posted)
  })
})

describe('taking a message back before the server confirmed it', () => {
  it('puts the first one into the box, stops its call, says the server may have it, and the same words keep its id', () => {
    for (const start of [page(), inThread()]) {
      globalThis.localStorage.clear()
      const step = pressed(start)
      const back = send(step.model, ThreadViewMessage.TookBack({ id: keyOf(step) }))
      assert.deepStrictEqual(names(back), ['Interrupt'])
      assert.deepStrictEqual([back.model.draft, back.model.busy, back.model.ownSend, back.model.queuing], ['fix the login', false, null, []])
      assert.include(back.model.notice, 'will not post it twice')

      const resent = send(back.model, ThreadViewMessage.Submitted({}))
      assert.deepStrictEqual([keyOf(resent), resent.model.notice], [keyOf(step), ''])
      assert.notStrictEqual(keyOf(pressed(back.model, 'fix the logout')), keyOf(step))
    }
  })

  it('goes before what was typed since', () => {
    const step = pressed(inThread())
    const back = send({ ...step.model, draft: 'and the logout' }, ThreadViewMessage.TookBack({ id: keyOf(step) })).model
    assert.strictEqual(back.draft, 'fix the login\nand the logout')
  })

  it('says so when the server had it after all', () => {
    const step = pressed(inThread())
    const back = send(step.model, ThreadViewMessage.TookBack({ id: keyOf(step) })).model
    assert.strictEqual(arrives(back, keyOf(step)).model.notice, 'That message had already been sent.')
  })

  it('deletes the first one with an honest word, and leaves what was typed since', () => {
    const step = pressed(inThread())
    const gone = send({ ...step.model, draft: 'and the logout' }, ThreadViewMessage.DiscardedQueued({ id: keyOf(step) }))
    assert.deepStrictEqual([names(gone), gone.model.draft, gone.model.queuing], [['Interrupt'], 'and the logout', []])
    assert.include(gone.model.notice, 'If the server already had it')
    assert.deepStrictEqual(inThread().queuing, [])
  })

  it('takes a waiting one back, or away, and has the server drop whatever arrived of it', () => {
    const running = { ...inThread(), busy: true, runId: 'run-1' }
    const queued = send({ ...running, draft: 'then the tests' }, ThreadViewMessage.SubmittedQueue()).model
    const id = queued.queuing[0]?.id ?? ''
    const back = send(queued, ThreadViewMessage.TookBack({ id }))
    assert.deepStrictEqual([names(back), back.model.draft, rows(back.model)], [['QueueTurn'], 'then the tests', []])
    const gone = send(queued, ThreadViewMessage.DiscardedQueued({ id }))
    assert.deepStrictEqual([names(gone), gone.model.draft, rows(gone.model)], [['QueueTurn'], '', []])

    const told = (state: 'gone' | 'posted' | 'unknown') => send(back.model, ThreadViewMessage.QueueWithdrawn({ threadId: 't1', id, state })).model.notice
    assert.deepStrictEqual(
      [told('gone'), told('posted'), told('unknown')],
      ['', 'That message had already been sent.', 'The server did not answer: that message may still be sent.'],
    )
  })

  it('sends nothing for one still held behind the first, which goes on alone', () => {
    const first = pressed(inThread())
    const second = send({ ...first.model, draft: 'then the tests' }, ThreadViewMessage.SubmittedQueue()).model
    const back = send(second, ThreadViewMessage.TookBack({ id: ThreadViewPart.ownQueuing(second)[0]?.id ?? '' }))
    assert.deepStrictEqual([names(back), back.model.draft], [[], 'then the tests'])
    assert.strictEqual(back.model.ownSend?.key, keyOf(first))
  })
})

describe('a message whose files take longer than ten seconds', () => {
  /** Whether the ten seconds after which it says "Not confirmed" run. */
  const waits = (model: ThreadViewModel) =>
    ThreadViewPart.subscriptions(model, message => message).some(each => each.key === Subscription.keyOf('late', model.ownSend?.key ?? ''))
  const uploading = (step: Step, done: number) => send(step.model, ThreadViewMessage.Uploading({ key: step.model.ownSend?.key ?? '', done, total: 2 }))

  it('is not called unconfirmed while they go up: its ten seconds start once the server has them all', () => {
    const step = send({ ...inThread(), draft: 'look at these', pending: [picture, picture] }, ThreadViewMessage.Submitted({}))
    assert.isTrue(waits(step.model), 'before a file goes, a silent server is one that did not answer')

    const half = uploading(step, 1)
    assert.isFalse(waits(half.model))
    assert.deepStrictEqual(states(late(half)), ['sending'])
    assert.deepStrictEqual(half.model.queuing[0]?.uploading, { done: 1, total: 2 })

    const whole = uploading(half, 2)
    assert.isTrue(waits(whole.model))
    assert.deepStrictEqual(states(late(whole)), ['unconfirmed'])
  })

  it('says so again when a create that took too long is followed by its files', () => {
    const step = send({ ...page(), draft: 'look at these', pending: [picture, picture] }, ThreadViewMessage.Submitted({}))
    const slow = { ...step, model: late(step) }
    assert.deepStrictEqual(states(slow.model), ['unconfirmed'])
    assert.deepStrictEqual(states(uploading(slow, 0).model), ['sending'])
  })

  it('is not confirmed when the connection goes while they are on their way', () => {
    const half = uploading(send({ ...inThread(), draft: 'look at these', pending: [picture, picture] }, ThreadViewMessage.Submitted({})), 1)
    const cut = send(half.model, ThreadViewMessage.SendUnanswered({ key: half.model.ownSend?.key ?? '' })).model
    assert.deepStrictEqual([states(cut), cut.queuing[0]?.uploading], [['unconfirmed'], null])
  })

  it('says at once that it waits when the page knows it is offline, and goes on by itself', () => {
    const step = send({ ...inThread(), draft: 'look at these', pending: [picture, picture] }, ThreadViewMessage.Submitted({}))
    const half = uploading(step, 1)
    const cut = { ...half, model: send(half.model, ThreadViewMessage.UploadLink({ offline: true })).model }
    const shown = (model: ThreadViewModel) => model.queuing.map(entry => ThreadViewPart.uploadOf(model, entry))
    assert.deepStrictEqual(shown(cut.model), [{ done: 1, total: 2, offline: true }])
    assert.deepStrictEqual([waits(cut.model), states(late(cut))], [false, ['sending']])
    const before = send(step.model, ThreadViewMessage.UploadLink({ offline: true })).model
    assert.isFalse(waits(before), 'also when it was pressed offline, before any file went')
    assert.deepStrictEqual(shown(send(cut.model, ThreadViewMessage.UploadLink({ offline: false })).model), [{ done: 1, total: 2 }])
    const words = send(pressed(inThread()).model, ThreadViewMessage.UploadLink({ offline: true })).model
    assert.isNull(shown(words).at(-1), 'words alone have nothing to upload')
  })
})

describe('a message whose copy comes before its answer', () => {
  it('stands once: the copy confirms it, and one whose answer was lost only has its turn left to start', () => {
    const step = pressed(inThread())
    const confirmed = arrives(step.model, keyOf(step))
    assert.deepStrictEqual([confirmed.model.queuing, sends(confirmed)], [[], []])

    const lost = send(step.model, ThreadViewMessage.SendUnanswered({ key: keyOf(step) })).model
    const unanswered = arrives(lost, keyOf(step))
    assert.deepStrictEqual(unanswered.model.queuing, [])
    assert.deepStrictEqual(
      sends(unanswered).flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, Option.getOrNull(Turn(command.args))]])),
      [['SendMessage', { correlationId: keyOf(step), posted: true }]],
      'the text is not posted again',
    )
  })

  it('leaves a call that is only late alone, and starts the turn once that call is lost', () => {
    const step = pressed(inThread())
    const key = keyOf(step)
    const looked = send(late(step), ThreadViewMessage.QueueLooked({ threadId: 't1', id: key, state: 'posted' }))
    for (const confirmed of [arrives(late(step), key), looked]) {
      assert.deepStrictEqual([confirmed.model.queuing, sends(confirmed)], [[], []], 'asking again would cancel the start under way')
      const lost = send(confirmed.model, ThreadViewMessage.SendUnanswered({ key }))
      assert.deepStrictEqual(
        sends(lost).flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, Option.getOrNull(Turn(command.args))]])),
        [['SendMessage', { correlationId: key, posted: true }]],
      )
    }
  })

  it('leaves the row of a reloaded page, without starting a turn by itself', () => {
    const step = pressed(inThread())
    const reloaded = arrives(inThread(), keyOf(step))
    assert.deepStrictEqual([rows(reloaded.model), sends(reloaded)], [[], []])
  })
})
