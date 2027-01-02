import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { viewer } from '@notrecode/web-plugin/viewer'
import { Option, Predicate } from 'effect'
import type { Message as ThreadMessage } from '@notrecode/threads/contracts'
import { SteerAnswer } from '@notrecode/threads/web/thread-send'
import { openThread, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'

/**
 * A message with pictures sent while a turn runs (plans/work/claude-runtime.md S6): the whole message goes to the
 * thread's queue, its pictures and their `@ImageN` names with it. The composer empties at the press and a refused queue
 * puts the words and pictures back. Nothing is refused and nothing is dropped.
 */

const argsOf = (command: Command.Command<unknown, unknown> | undefined) => (command === undefined || command._tag === 'Interrupt' ? undefined : command.args)

const nameOf = (command: Command.Command<unknown, unknown>) => (command._tag === 'Interrupt' ? '' : command.name)
/** The commands a press sends, without the scroll that lands the reader on its message. */
const sent = (commands: ReadonlyArray<Command.Command<unknown, unknown>>) => commands.map(nameOf).filter(name => name !== 'LandOnNewest')
const names = (step: { readonly commands: ReadonlyArray<Command.Command<unknown, unknown>> }) => step.commands.map(nameOf)

const argOf = (command: Command.Command<unknown, unknown>, name: string) => {
  const args = argsOf(command)
  return Predicate.hasProperty(args, name) ? args[name] : undefined
}

const send = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message)

const picture = { name: 'shot.png', mediaType: 'image/png', size: 70, dataUrl: 'data:image/png;base64,AAAA', imageRef: '@Image1' }

/** A thread whose turn runs, with a draft naming one pasted picture. */
const running = (): ThreadViewModel => ({
  ...openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined),
  busy: true,
  runId: 'run-1',
  draft: 'what is wrong in @Image1 ',
  pending: [picture],
})

/** The `seq`th queued message once Send all put it in the thread: posted under its row's id. */
const posted = (seq: number): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `message ${seq}` }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `q${seq}`,
  at: seq,
})

const states = (model: ThreadViewModel) => ThreadViewPart.ownQueuing(model).map(entry => [entry.text, entry.state])
const idOf = (model: ThreadViewModel, text: string) => model.queuing.find(entry => entry.text === text)?.id ?? ''

describe('a message queued before its new thread exists', () => {
  // Fleet run 2952624dc338135a: on a busy machine the press after a new thread's first message did nothing at all.
  const starting = () => {
    const first = send({ ...ThreadViewPart.init().model, draft: 'first' }, ThreadViewMessage.Submitted({}))
    assert.strictEqual(first.commands[0]?.name, 'CreateThread')
    return send({ ...first.model, draft: 'second @Image1', pending: [picture] }, ThreadViewMessage.SubmittedQueue())
  }

  const createdThread = ThreadViewMessage.CreatedThread({ threadId: 't1', title: 'first', text: 'first', correlationId: '', posted: true })

  it('shows at the press, and goes under the same id once the first one has its turn', () => {
    const pressed = starting()
    const [entry] = ThreadViewPart.ownQueuing(pressed.model)
    assert.deepInclude(entry, { text: 'second @Image1', files: [picture], state: 'sending' })
    assert.strictEqual(pressed.model.draft, '')
    assert.deepStrictEqual(pressed.commands, [], 'there is no thread to send it to yet')

    const created = send(pressed.model, createdThread)
    assert.deepStrictEqual(names(created), ['SendMessage'], 'sent now, it would reach an idle thread and go before the first')
    const running = send(created.model, ThreadViewMessage.StartedRun({ runId: 'run-1' }))
    assert.deepStrictEqual(names(running), ['QueueTurn'])
    assert.deepInclude(argsOf(running.commands[0]), { threadId: 't1', id: entry?.id, text: 'second @Image1', files: [picture] })
    assert.strictEqual(running.model.queuing[0]?.id, entry?.id)
  })

  it('several go out in the order they were pressed, each once', () => {
    const third = send({ ...starting().model, draft: 'third' }, ThreadViewMessage.SubmittedQueue())
    // Enter and Now, pressed after the thread exists but before its turn, wait behind the others too.
    const created = send(third.model, createdThread).model
    const fourth = send({ ...created, draft: 'fourth' }, ThreadViewMessage.Submitted({}))
    const fifth = send({ ...fourth.model, draft: 'fifth' }, ThreadViewMessage.SubmittedNow())
    // Nothing goes to the server before the thread has its turn. The press that holds a steer for that turn lands on the
    // message it will carry; a queued message, and one pressed behind a held steer, show above the message box and move nobody.
    assert.deepStrictEqual(names(third), [], 'a queued message moves nobody')
    assert.deepStrictEqual(names(fourth), [], 'nor one pressed for the queue behind the first message')
    assert.deepStrictEqual(names(fifth), ['LandOnNewest'], 'a steer pressed at once lands on the message it will carry')

    const running = send(fifth.model, ThreadViewMessage.StartedRun({ runId: 'run-1' }))
    // The steer goes out with the turn it steers, `now`; the three presses held for the queue go one at a time, in the
    // order they were made.
    assert.deepStrictEqual(
      running.commands.map(command => [nameOf(command), argOf(command, 'text')]),
      [
        ['SteerTurn', 'fifth'],
        ['QueueTurn', 'second @Image1'],
        ['QueueTurn', 'third'],
        ['QueueTurn', 'fourth'],
      ],
    )
    for (const command of running.commands.slice(1)) assert.include(command, { mode: 'queue' }, 'one at a time')
    assert.include(argsOf(running.commands[0]), { mode: 'now' }, 'the steer goes to the turn it waited for')
    assert.strictEqual(new Set(running.commands.map(command => argOf(command, 'id'))).size, 4)
    assert.deepStrictEqual(names(send(running.model, ThreadViewMessage.StartedRun({ runId: 'run-1' }))), [], 'a second answer sends nothing again')
  })

  it('the messages another thread waits with never go to the new one', () => {
    const waiting = send(
      { ...openThread(starting().model, 't2', 'Another thread', undefined), busy: true, runId: 'run-2', draft: 'theirs' },
      ThreadViewMessage.SubmittedQueue(),
    )
    assert.deepStrictEqual(names(waiting), ['QueueTurn'])
    assert.deepStrictEqual(names(send(waiting.model, createdThread)), ['SendMessage'])
  })

  it('goes back before what was typed since, with the pictures of all, when the thread could not be made', () => {
    const typed = { ...picture, name: 'typed.png' }
    const since = { ...starting().model, draft: 'typed since @Image1', pending: [typed] }
    const failed = send(since, ThreadViewMessage.SendFailed({ message: 'offline', posted: false, tag: '' }))
    assert.deepStrictEqual(failed.model.queuing, [])
    assert.strictEqual(failed.model.draft, 'first\nsecond @Image1\ntyped since @Image2')
    assert.deepStrictEqual(failed.model.pending, [picture, { ...typed, imageRef: '@Image2' }])
    assert.deepStrictEqual(names(failed), [])
  })

  it('leaves the words of a first message the server already holds in the thread, never in the box as well', () => {
    const created = send({ ...starting().model, draft: 'typed since' }, createdThread).model
    const failed = send(created, ThreadViewMessage.SendFailed({ message: 'no agent', posted: false, tag: '' })).model
    assert.deepStrictEqual([failed.draft, failed.error], ['typed since', 'no agent'])
  })

  it('stay on their rows with Send again when the first one never gets its turn, and still go behind its retry', () => {
    // Its pictures were still on their way, so the server does not hold the first one yet.
    const created = send({ ...starting().model, draft: 'typed since' }, { ...createdThread, posted: false }).model
    const failed = send(created, ThreadViewMessage.SendFailed({ message: 'upload failed', posted: false, tag: '' }))
    assert.strictEqual(failed.model.draft, 'first\ntyped since', 'only the first one goes back, before what was typed since')
    assert.deepStrictEqual(states(failed.model), [['second @Image1', 'unconfirmed']])
    assert.deepStrictEqual(names(failed), [], 'nothing is sent by itself')

    const id = idOf(failed.model, 'second @Image1')
    const alone = send(failed.model, ThreadViewMessage.QueuedAgain({ id }))
    assert.deepInclude(argsOf(alone.commands[0]), { id, again: true }, 'Send again works without the first one')

    const retried = send({ ...failed.model, turnKnown: true, draft: 'first' }, ThreadViewMessage.Submitted({})).model
    const waits = send(retried, ThreadViewMessage.QueuedAgain({ id }))
    assert.deepStrictEqual([names(waits), states(waits.model)], [[], [['second @Image1', 'sending']]], 'it does not overtake the retry')
    const running = send(waits.model, ThreadViewMessage.StartedRun({ runId: 'run-1' }))
    assert.deepStrictEqual(names(running), ['QueueTurn'])
    assert.deepInclude(argsOf(running.commands[0]), { id, files: [picture], again: true })
  })
})

describe('a message with pictures sent while a turn runs', () => {
  it('Enter and Now steer the whole message with its pictures into the running turn, under one sender id', () => {
    const cases = [
      [ThreadViewMessage.Submitted({ correlationId: 'press-1' }), 'next-step'],
      [ThreadViewMessage.SubmittedNow(), 'now'],
    ] as const
    for (const [message, mode] of cases) {
      const step = send(running(), message)
      assert.strictEqual(step.model.error, '', `${message._tag} is not refused`)
      assert.strictEqual(step.commands[0]?.name, 'SteerTurn', `${message._tag} steers`)
      assert.deepInclude(argsOf(step.commands[0]), {
        runId: 'run-1',
        threadId: 't1',
        text: 'what is wrong in @Image1',
        files: [picture],
        mode,
      })
    }
    assert.deepInclude(argsOf(send(running(), ThreadViewMessage.Submitted({ correlationId: 'press-1' })).commands[0]), { correlationId: 'press-1' })
  })

  it('Queue still queues the whole message with its pictures', () => {
    const step = send(running(), ThreadViewMessage.SubmittedQueue())
    assert.strictEqual(step.model.error, '', 'SubmittedQueue is not refused')
    assert.strictEqual(step.commands[0]?.name, 'QueueTurn', 'SubmittedQueue queues')
    assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text: 'what is wrong in @Image1', files: [picture], place: null })
  })

  it('empties the composer at the press, steers once, and settles without touching what was typed since', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    assert.strictEqual(sending.model.draft, '', 'the press empties the field')
    assert.lengthOf(sending.model.pending, 0, 'and its pictures')
    // A second press while the first is out sends nothing more.
    assert.lengthOf(send(sending.model, ThreadViewMessage.Submitted({})).commands, 0)
    const typed = send(sending.model, ThreadViewMessage.UpdatedDraft({ value: 'next one' }))
    const steered = send(typed.model, ThreadViewMessage.Steered({ runId: 'run-1', delivered: 'next-step', messageId: 'm1', mode: 'next-step' }))
    assert.strictEqual(steered.model.draft, 'next one', 'what was typed since the press stays')
    assert.lengthOf(steered.model.pending, 0)
  })

  // The press said nothing and the words stayed where they were, as if it had not been made.
  it('a steer pressed before the turn has an id waits in the queue instead of doing nothing', () => {
    for (const press of [ThreadViewMessage.Submitted({}), ThreadViewMessage.SubmittedNow()]) {
      const step = send({ ...running(), runId: '' }, press)
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn', press._tag)
      assert.lengthOf(step.model.queuing, 1)
      assert.strictEqual(step.model.draft, '')
    }
  })

  it('a steer the runtime queued instead settles like the queue: clears the draft and reads it again', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    const queued = send(sending.model, ThreadViewMessage.Steered({ runId: 'run-1', delivered: 'queued', messageId: '', mode: 'next-step' }))
    assert.strictEqual(queued.model.draft, '')
    assert.lengthOf(queued.model.pending, 0)
    assert.strictEqual(queued.model.queued, sending.model.queued + 1, 'the dock reads the queue again')
  })

  // Owner 2026-12-15: on a thread whose external turn had ended with subagents still running, Enter showed nothing,
  // then the message posted while its words stayed in the composer until `agent.queue.add` answered, long after.
  it('a text-only queue or steer press empties the field at once, ignores repeated presses, and clears it once', () => {
    const typedOnly: ThreadViewModel = { ...running(), draft: 'check the subagents', pending: [] }
    for (const press of [ThreadViewMessage.SubmittedQueue(), ThreadViewMessage.Submitted({}), ThreadViewMessage.SubmittedNow()]) {
      const first = send(typedOnly, press)
      assert.strictEqual(first.model.draft, '', `${press._tag} empties the field before the server answers`)
      assert.lengthOf(sent(first.commands), 1, `${press._tag} sends once`)
      const landing = first.commands.filter(command => nameOf(command) === 'LandOnNewest')
      assert.lengthOf(
        landing,
        press._tag === 'SubmittedQueue' ? 0 : 1,
        press._tag === 'SubmittedQueue' ? `${press._tag} is queued, so nothing lands` : `${press._tag} steers, and lands on its message`,
      )
      const again = send(send(first.model, press).model, press)
      assert.lengthOf(again.commands, 0, `a repeated ${press._tag} sends nothing more`)
      const answered = send(
        again.model,
        first.commands[0]?.name === 'QueueTurn'
          ? ThreadViewMessage.QueuedMessage({ threadId: 't1', id: first.model.queuing[0]?.id ?? '' })
          : ThreadViewMessage.Steered({ runId: 'run-1', delivered: 'next-step', messageId: 'm9', mode: 'next-step' }),
      )
      assert.strictEqual(answered.model.draft, '', `${press._tag}: the answer brings nothing back`)
      assert.isNull(answered.model.sending)
    }
  })

  const typedOnly = (draft: string): ThreadViewModel => ({ ...running(), draft, pending: [] })
  it('a queued draft is a pending row of the queue card from the press until the card read its stored row', () => {
    const pressed = send(typedOnly('check the subagents'), ThreadViewMessage.SubmittedQueue())
    const id = idOf(pressed.model, 'check the subagents')
    assert.deepInclude(argsOf(pressed.commands[0]), { id }, 'the row and the call share one id')
    assert.deepStrictEqual(states(pressed.model), [['check the subagents', 'sending']], 'shown at the press')
    const answered = send(pressed.model, ThreadViewMessage.QueuedMessage({ threadId: 't1', id }))
    assert.deepStrictEqual(states(answered.model), [['check the subagents', 'queued']], 'kept until the card read it')
    assert.deepStrictEqual(send(answered.model, ThreadViewMessage.ReadQueue({ ids: [id], sendable: 1 })).model.queuing, [], 'the stored row takes its place')

    const refused = send(pressed.model, ThreadViewMessage.QueueFailed({ threadId: 't1', id, message: 'Could not queue it: the queue is offline' }))
    assert.deepStrictEqual(refused.model.queuing, [], 'a refused draft leaves the card')
    assert.strictEqual(refused.model.draft, 'check the subagents', 'and goes back into the composer')
  })

  // Owner 2026-12-16: under host load a queue press that landed while the previous press was still unanswered was
  // dropped or lost its pending row, so the words looked sent while the server's queue row said Sending….
  it('a queue press while the last send is unanswered queues its own message, shows its pending row, and leaves the send’s ack alone', () => {
    const pressed = send(typedOnly('first'), ThreadViewMessage.SubmittedQueue())
    const typed = send(pressed.model, ThreadViewMessage.UpdatedDraft({ value: 'second' })).model
    const second = send(typed, ThreadViewMessage.SubmittedQueue())
    assert.strictEqual(second.commands[0]?.name, 'QueueTurn', 'the press is queued, not dropped')
    assert.deepInclude(argsOf(second.commands[0]), { threadId: 't1', text: 'second', files: [] })
    assert.strictEqual(second.model.draft, '', 'only its own words leave the field')
    assert.deepStrictEqual(
      states(second.model),
      [
        ['first', 'sending'],
        ['second', 'sending'],
      ],
      'both presses show as pending rows',
    )
    assert.deepInclude(second.model.sending, { draft: 'first' }, 'the first press keeps its own ack')

    const [first, other] = [idOf(second.model, 'first'), idOf(second.model, 'second')]
    const answered = send(second.model, ThreadViewMessage.QueuedMessage({ threadId: 't1', id: first }))
    assert.isNull(answered.model.sending)
    assert.deepStrictEqual(
      states(answered.model),
      [
        ['first', 'queued'],
        ['second', 'sending'],
      ],
      'its answer settles its row alone',
    )
    assert.strictEqual(answered.model.queued, second.model.queued + 1)
    const both = send(answered.model, ThreadViewMessage.QueuedMessage({ threadId: 't1', id: other })).model
    assert.deepStrictEqual(send(both, ThreadViewMessage.ReadQueue({ ids: [first, other], sendable: 2 })).model.queuing, [], 'the stored rows take their place')

    const refused = send(second.model, ThreadViewMessage.QueueFailed({ threadId: 't1', id: other, message: 'Could not queue it: the queue is offline' }))
    assert.deepStrictEqual(states(refused.model), [['first', 'sending']], 'a refused press leaves only its own pending row out')
    assert.strictEqual(refused.model.draft, 'second', 'its words come back to the composer')
    assert.deepInclude(refused.model.sending, { draft: 'first' }, 'the send in flight keeps its ack')
  })

  // Owner 2026-12-24: messages queued on a busy machine "dont appear anywhere".
  it('counts what this page pressed before the server says anything, and never the same message twice', () => {
    const pressed = send(typedOnly('first'), ThreadViewMessage.SubmittedQueue()).model
    assert.isUndefined(ThreadViewPart.queuedCount(typedOnly('')), 'nothing read and nothing pressed says nothing')
    assert.strictEqual(ThreadViewPart.queuedCount(pressed), 1)
    const read = send(pressed, ThreadViewMessage.ReadQueue({ ids: ['q0', idOf(pressed, 'first')], sendable: 2 })).model
    assert.strictEqual(ThreadViewPart.queuedCount(read), 2)
    assert.isNull(read.sending, 'a read that holds the message is its answer')
  })

  it('an answer that never came says so on the row, and Send again repeats the same id after a look', () => {
    const pressed = send(typedOnly('first'), ThreadViewMessage.SubmittedQueue()).model
    const id = idOf(pressed, 'first')
    const lost = send(pressed, ThreadViewMessage.QueueUnanswered({ threadId: 't1', id, message: '' }))
    assert.deepStrictEqual(states(lost.model), [['first', 'unconfirmed']])
    assert.strictEqual(lost.model.draft, '', 'the words stay on the row, not also in the composer')
    assert.lengthOf(lost.commands, 0, 'nothing is sent again by itself')
    assert.lengthOf(send(pressed, ThreadViewMessage.QueuedAgain({ id })).commands, 0, 'only an unconfirmed row sends again')

    const again = send(lost.model, ThreadViewMessage.QueuedAgain({ id }))
    assert.deepInclude(argsOf(again.commands[0]), { id, text: 'first', again: true })
    assert.lengthOf(send(again.model, ThreadViewMessage.QueuedAgain({ id })).commands, 0, 'a second press sends nothing')
    assert.deepStrictEqual(states(send(lost.model, ThreadViewMessage.QueueLooked({ threadId: 't1', id, state: 'posted' })).model), [['first', 'queued']])
    assert.deepStrictEqual(send(lost.model, ThreadViewMessage.DiscardedQueued({ id })).model.queuing, [])
  })

  it('an answer for another thread changes nothing on the one that is open', () => {
    const pressed = send(typedOnly('first'), ThreadViewMessage.SubmittedQueue()).model
    const elsewhere = openThread(pressed, 't2', 'Another thread', undefined)
    const failed = send(elsewhere, ThreadViewMessage.QueueFailed({ threadId: 't1', id: idOf(pressed, 'first'), message: 'the queue is offline' })).model
    assert.strictEqual(failed.draft, '')
    assert.strictEqual(failed.error, '')
  })

  it('a refused steer puts the draft and its picture back, with the reason', () => {
    const sending = send(running(), ThreadViewMessage.Submitted({}))
    const refused = send(sending.model, ThreadViewMessage.SteerFailed({ message: 'Could not steer it: the turn ended' }))
    assert.strictEqual(refused.model.draft, 'what is wrong in @Image1 ')
    assert.deepStrictEqual(refused.model.pending, [picture])
    assert.include(refused.model.error, 'the turn ended')
    const again = send(refused.model, ThreadViewMessage.Submitted({}))
    assert.deepStrictEqual(sent(again.commands), ['SteerTurn'], 'and the next press steers again')
    assert.deepStrictEqual(again.commands.map(nameOf), ['SteerTurn', 'LandOnNewest'], 'and lands on its message')
  })

  // Owner 2026-12-12: editing a queued message brought back "@Image1" as plain words, its picture gone.
  it('an edited queued message comes back with its pictures, renamed when the draft already uses their names', () => {
    const idle = { ...openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined), draft: '', pending: [] }
    const back = send(idle, ThreadViewMessage.RestoredQueued({ text: 'what is wrong in @Image1', files: [picture], place: null }))
    assert.strictEqual(back.model.draft, 'what is wrong in @Image1')
    assert.deepStrictEqual(back.model.pending, [picture])

    const busyDraft = { ...idle, draft: 'look at @Image1 ', pending: [{ ...picture, name: 'other.png' }] }
    const merged = send(busyDraft, ThreadViewMessage.RestoredQueued({ text: 'what is wrong in @Image1', files: [picture], place: null }))
    assert.strictEqual(merged.model.draft, 'look at @Image1\n\nwhat is wrong in @Image2')
    assert.deepStrictEqual(
      merged.model.pending.map(file => [file.name, file.imageRef]),
      [
        ['other.png', '@Image1'],
        ['shot.png', '@Image2'],
      ],
    )
  })

  it("a queued message's pictures open in the gallery, their thumbnails read", () => {
    const idle = openThread(ThreadViewPart.init().model, 't1', 'Pictures', undefined)
    const images = [
      { uri: 'artifact:2', name: 'b.png' },
      { uri: 'artifact:1', name: 'a.png' },
    ]
    const step = send(idle, ThreadViewMessage.OpenedQueuedImages({ images }))
    assert.strictEqual(step.model.gallery, 'artifact:2', 'the gallery opens on the picture asked for')
    assert.deepStrictEqual(step.model.queuedImages, images)
    assert.deepStrictEqual(
      step.commands.filter(command => command.name === 'LoadThumb').map(command => argsOf(command)),
      [
        { uri: 'artifact:2', threadId: 't1' },
        { uri: 'artifact:1', threadId: 't1' },
      ],
    )
  })

  // Owner 2026-12-14: a draft of one annotation and no words could not be queued while a turn ran.
  it('a draft of annotations alone is queued while a turn runs, by Enter, Now and the queue button', () => {
    const annotated: ThreadViewModel = { ...running(), draft: '', pending: [], sendable: [{ threadId: 't1', item: 'annotations', ids: ['a1'] }] }
    for (const message of [ThreadViewMessage.Submitted({}), ThreadViewMessage.SubmittedNow(), ThreadViewMessage.SubmittedQueue()]) {
      const step = send(annotated, message)
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn', `${message._tag} queues the annotations`)
      assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text: '', files: [], annotations: ['a1'] })
    }
  })

  // Owner 2026-12-24: a message sent while a turn ran left its annotations in the composer, and went without them.
  it('words sent while a turn runs take the annotations with them, out of the composer at the press', () => {
    const annotated: ThreadViewModel = {
      ...running(),
      draft: 'look at these',
      pending: [],
      sendable: [
        { threadId: 't1', item: 'annotations', ids: ['a1', 'a2'] },
        { threadId: 't2', item: 'annotations', ids: ['b1'] },
      ],
    }
    for (const [message, name] of [
      [ThreadViewMessage.Submitted({}), 'SteerTurn'],
      [ThreadViewMessage.SubmittedNow(), 'SteerTurn'],
      [ThreadViewMessage.SubmittedQueue(), 'QueueTurn'],
    ] as const) {
      const step = send(annotated, message)
      assert.strictEqual(step.commands[0]?.name, name)
      assert.deepInclude(argsOf(step.commands[0]), { text: 'look at these', annotations: ['a1', 'a2'] })
      assert.deepStrictEqual(
        step.model.sendable.map(entry => entry.threadId),
        ['t2'],
        `${message._tag} leaves only another thread's`,
      )
    }
  })

  it('annotations made while the last send is unanswered go with the next press, alone or with words', () => {
    const pressed = send({ ...running(), draft: 'first', pending: [] }, ThreadViewMessage.SubmittedQueue()).model
    const annotated: ThreadViewModel = { ...pressed, sendable: [{ threadId: 't1', item: 'annotations', ids: ['a1'] }] }
    for (const text of ['', 'second']) {
      const step = send({ ...annotated, draft: text }, ThreadViewMessage.SubmittedQueue())
      assert.strictEqual(step.commands[0]?.name, 'QueueTurn')
      assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1', text, annotations: ['a1'] })
      assert.deepStrictEqual(step.model.sendable, [])
    }
  })

  // dshfiles: Cmd/Ctrl+Enter on an empty draft over a running turn steers every queued message into it.
  it('Cmd+Enter on an empty draft steers the whole queue into the running turn', () => {
    const empty: ThreadViewModel = { ...running(), draft: '', pending: [] }
    const step = send(empty, ThreadViewMessage.SubmittedNow())
    assert.strictEqual(step.commands[0]?.name, 'SteerQueued')
    assert.deepInclude(argsOf(step.commands[0]), { threadId: 't1' })
    assert.strictEqual(step.model.sendingAll, 'sending', 'every row says it goes in the same update')
    assert.lengthOf(send(step.model, ThreadViewMessage.SubmittedNow()).commands, 0, 'a second press sends nothing twice')
    assert.lengthOf(send(step.model, ThreadViewMessage.SentAllQueued({})).commands, 0, 'nor does the button after the shortcut')
    assert.lengthOf(send({ ...empty, busy: false, runId: '' }, ThreadViewMessage.SubmittedNow()).commands, 0, 'nothing runs: nothing to steer into')
  })

  it('an invitation’s guest sends the whole queue, by the shortcut or the page action', () => {
    const before = viewer.participant
    viewer.participant = Option.some('guest:inv:1')
    try {
      const empty: ThreadViewModel = { ...running(), draft: '', pending: [], queueIds: ['q1', 'q2'] }
      for (const press of [ThreadViewMessage.SubmittedNow(), ThreadViewMessage.SentAllQueued({})]) {
        const step = send(empty, press)
        assert.include(
          step.commands.map(command => (command._tag === 'Interrupt' ? '' : command.name)),
          'SteerQueued',
        )
        assert.strictEqual(step.model.sendingAll, 'sending', 'every row says it goes')
      }
    } finally {
      viewer.participant = before
    }
  })

  it('a message nobody confirmed stays on its row, and nothing sends it, where the page may not ask whether it arrived', () => {
    const pressed = send(typedOnly('first'), ThreadViewMessage.SubmittedQueue()).model
    const id = idOf(pressed, 'first')
    const lost = send(pressed, ThreadViewMessage.QueueUnanswered({ threadId: 't1', id, message: '' })).model
    const looked = send(lost, ThreadViewMessage.QueueLooked({ threadId: 't1', id, state: 'unknown' }))
    assert.deepStrictEqual(states(looked.model), [['first', 'unconfirmed']])
    assert.lengthOf(looked.commands, 0)
    const back = send(looked.model, ThreadViewMessage.TookBack({ id })).model
    assert.strictEqual(back.draft, 'first', 'Edit gives the words back')
  })

  it('the answer to Send all makes the turn read the first message, and says on its row why one stayed', () => {
    const pressed = send({ ...running(), draft: '', pending: [], queueIds: ['q1', 'q2', 'q3'] }, ThreadViewMessage.SentAllQueued({})).model
    const answered = send(
      pressed,
      ThreadViewMessage.AllQueuedSent({
        sent: [
          { id: 'q1', posted: 'm1' },
          { id: 'q2', posted: 'm2' },
        ],
        stopped: { id: 'q3', reason: 'the turn takes no pictures' },
        error: '',
      }),
    )
    assert.isNull(answered.model.sendingAll)
    assert.strictEqual(answered.model.queued, pressed.queued + 1, 'the card reads the queue again')
    assert.deepStrictEqual(answered.model.queueIds, ['q3'], 'the thread’s line counts at once only what still waits')
    assert.strictEqual(answered.model.steers.q1?.taking, 'sending', 'a sent row says so until that read')
    assert.strictEqual(answered.model.steers.q3?.refused, 'Still queued: the turn takes no pictures')
    // Taking the second one would put it in front of the first.
    assert.deepInclude(argsOf(answered.commands.find(command => command.name === 'TakeSteer')), { messageId: 'm1' })
    assert.isUndefined(answered.model.steers.m2?.taking)

    // Seen on the built-in agent: the first message said in red that it waits, and the others "Sending…" for the whole step.
    const messages = [posted(1), posted(2)]
    const said = (model: ThreadViewModel) => ThreadViewPart.rows(model).flatMap(row => (row._tag === 'User' ? [[row.steer, row.together]] : []))
    const together = { count: 2, first: 'm1' }
    assert.deepStrictEqual(said({ ...answered.model, messages }).at(-1), [{ state: 'queued', mode: 'next-step', taking: 'sending' }, together])
    const waits = send({ ...answered.model, messages }, SteerAnswer.shown('m1', { delivered: false, reason: 'step-end' }, true)).model
    // One line under the last of them speaks for both, and it knows that a press would change nothing before the next step.
    assert.deepStrictEqual(said(waits), [
      [undefined, undefined],
      [{ state: 'queued', mode: 'next-step', readAt: 'step-end' }, together],
    ])

    const refused = send(pressed, ThreadViewMessage.AllQueuedSent({ sent: [], stopped: null, error: 'Disconnected' })).model
    assert.isNull(refused.sendingAll)
    assert.include(refused.error, 'Disconnected')

    const elsewhere = openThread(pressed, 't2', 'Another thread', undefined)
    const late = send(elsewhere, ThreadViewMessage.AllQueuedSent({ sent: [{ id: 'q1', posted: 'm1' }], stopped: null, error: '' }))
    assert.isUndefined(late.model.steers.m1, 'an answer that comes after another thread was opened changes nothing there')
    assert.lengthOf(late.commands, 0)
  })

  // Owner 2026-12-23: an edited message "should use the position where it was before the edits", not the end of the queue.
  it('an edited message is queued again where it stood, also after a failed press, and a new one goes last', () => {
    const empty: ThreadViewModel = { ...running(), draft: '', pending: [] }
    const editing = send(empty, ThreadViewMessage.RestoredQueued({ text: 'second', files: [], place: 7 })).model
    const typed = send(editing, ThreadViewMessage.ComposerTyped({ value: 'second, better' })).model
    const queued = send(typed, ThreadViewMessage.SubmittedQueue())
    assert.deepInclude(argsOf(queued.commands[0]), { text: 'second, better', place: 7 })
    assert.isNull(queued.model.queuePlace, 'the next draft is a new message')

    const failed = send(
      queued.model,
      ThreadViewMessage.QueueFailed({ threadId: 't1', id: queued.model.queuing[0]?.id ?? '', message: 'Could not queue it: the queue is offline' }),
    ).model
    assert.deepInclude(argsOf(send(failed, ThreadViewMessage.SubmittedQueue()).commands[0]), { place: 7 })

    const cleared = send(send(editing, ThreadViewMessage.ComposerTyped({ value: '' })).model, ThreadViewMessage.ComposerTyped({ value: 'new' })).model
    assert.deepInclude(argsOf(send(cleared, ThreadViewMessage.SubmittedQueue()).commands[0]), { text: 'new', place: null })

    const both = send(editing, ThreadViewMessage.RestoredQueued({ text: 'first', files: [], place: 3 })).model
    assert.strictEqual(both.queuePlace, 3, 'two edited messages in one draft take the place nearer the front')
  })
})
