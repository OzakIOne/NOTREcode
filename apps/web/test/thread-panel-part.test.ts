import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { RunControlMessage, RunControlPart } from '../src/web/shell/thread/run-control-part.ts'
import { showThread, ThreadPanelMessage, type ThreadPanelModel, ThreadPanelOut, ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { ThreadViewMessage } from '../src/web/shell/thread/thread-view-part.ts'

/**
 * The thread panel as a part of the Effect UI shell (`plans/30-effect-ui.md` §6): the cross-talk the Foldkit
 * panel did between its children, the outbox the shell reads for one update, and two panels kept apart.
 */

const toView = (message: ThreadViewMessage) => ThreadPanelMessage.GotThreadViewMessage({ message })

const argsOf = (command: Command.Command<unknown, unknown> | undefined) => (command === undefined || command._tag === 'Interrupt' ? undefined : command.args)

const onThread = (threadId: string, title: string): ThreadPanelModel =>
  showThread(ThreadPanelPart.init().model, { threadId, title, choice: undefined, runId: '' })

const parkedRun = (model: ThreadPanelModel): ThreadPanelModel => ({
  ...model,
  runControl: { ...RunControlPart.init('run-1'), state: 'failed', reason: 'The model refused.' },
})

describe('thread panel part', () => {
  it('opens with the thread view’s read of who this page is, wrapped for the panel', () => {
    const opened = ThreadPanelPart.init()
    assert.deepStrictEqual(
      opened.commands.map(command => command.name),
      ['LoadContext'],
    )
    assert.isNull(opened.model.outbox)
  })

  it('a started turn resets the run control to that run and keeps the review of the same thread', () => {
    const model = { ...parkedRun(onThread('t1', 'Fix login')), reviewCard: { ...onThread('t1', 'x').reviewCard, changes: 'kept' } }
    const next = ThreadPanelPart.update(model, toView(ThreadViewMessage.StartedRun({ runId: 'run-2' })))
    assert.deepStrictEqual(next.model.runControl, RunControlPart.init('run-2'))
    assert.strictEqual(next.model.reviewCard.changes, 'kept')
    assert.isNull(next.model.outbox, 'a started turn asks the shell for nothing')
  })

  it('a file drop reads the files into the composer, and a thread that cannot take them reads nothing and drops the mask', () => {
    const notes = new File(['all green'], 'notes.md', { type: 'text/markdown' })
    const idle = ThreadPanelPart.update(onThread('t1', 'Fix login'), ThreadPanelMessage.DragEntered()).model
    assert.isTrue(idle.dropping)
    const dropped = ThreadPanelPart.update(idle, ThreadPanelMessage.DroppedFiles({ files: [notes] }))
    assert.isFalse(dropped.model.dropping)
    assert.deepStrictEqual(
      dropped.commands.map(command => command.name),
      ['ReadFiles'],
    )
    const viewOnly = { ...idle, threadView: { ...idle.threadView, rights: ['read' as const] } }
    const refused = ThreadPanelPart.update(viewOnly, ThreadPanelMessage.DroppedFiles({ files: [notes] }))
    assert.isFalse(refused.model.dropping)
    assert.deepStrictEqual(refused.commands, [])
    assert.isFalse(ThreadPanelPart.update(idle, ThreadPanelMessage.DragLeft()).model.dropping)
  })

  it('a turn a header child started is the one the header follows', () => {
    const next = ThreadPanelPart.update(parkedRun(onThread('t1', 'Fix login')), ThreadPanelMessage.HeaderAsked({ ask: { _tag: 'FollowRun', runId: 'run-3' } }))
    assert.deepStrictEqual(next.model.runControl, RunControlPart.init('run-3'))
  })

  it('opening another thread resets the run and the review, keeps its model and effort choice, and follows a handoff’s run', () => {
    const model = { ...parkedRun(onThread('t1', 'Fix login')), reviewCard: { ...onThread('t1', 'x').reviewCard, changes: 'old' } }
    const other = showThread(model, { threadId: 't2', title: 'Other', choice: { id: 'reviewer', model: 'scripted/alt', effort: 'high' }, runId: 'run-9' })
    assert.deepStrictEqual(other.runControl, RunControlPart.init('run-9'))
    assert.deepInclude(other.reviewCard, { threadId: 't2', review: null, changes: '' })
    assert.deepInclude(other.threadView, { threadId: 't2', title: 'Other', agent: { id: 'reviewer', model: 'scripted/alt' }, effort: 'high' })
    assert.strictEqual(showThread(model, { threadId: 't3', title: 'Plain', choice: undefined, runId: '' }).threadView.effort, '')
  })

  it('Created and PaletteAsked each reach the outbox once, and the next update clears it', () => {
    const fresh = { ...ThreadPanelPart.init().model, threadView: { ...ThreadPanelPart.init().model.threadView, draft: 'New topic' } }
    const asks: ReadonlyArray<readonly [ThreadPanelModel, ThreadPanelMessage, ThreadPanelModel['outbox']]> = [
      [
        fresh,
        toView(ThreadViewMessage.CreatedThread({ threadId: 't9', title: 'New topic', text: 'New topic', correlationId: '' })),
        { _tag: 'Created', threadId: 't9', title: 'New topic' },
      ],
    ]
    for (const [model, message, outbox] of asks) {
      const asked = ThreadPanelPart.update(model, message)
      assert.deepStrictEqual(asked.model.outbox, outbox)
      assert.isTrue(Schema.is(ThreadPanelOut)(asked.model.outbox), 'the shell decodes what it reads')
      assert.isNull(ThreadPanelPart.update(asked.model, toView(ThreadViewMessage.UpdatedDraft({ value: 'x' }))).model.outbox, `${outbox?._tag} is read once`)
    }
  })

  it('a child’s Commands come back wrapped in the panel’s messages', () => {
    const model = { ...onThread('t1', 'Fix login'), runControl: { ...RunControlPart.init('run-1'), pendingApproval: { key: 'a1', reason: 'fs.write' } } }
    const approved = ThreadPanelPart.update(model, ThreadPanelMessage.GotRunControlMessage({ message: RunControlMessage.Approve() }))
    assert.deepStrictEqual(
      approved.commands.map(command => command.name),
      ['AnswerApproval'],
    )
    assert.isTrue(approved.model.runControl.answering)
  })
})

describe('two thread panels', () => {
  it('keep their own archive holds, and opening another thread closes them', () => {
    const left = onThread('t1', 'Fix login')
    assert.deepStrictEqual(left.holds, { open: false })
    const opened = ThreadPanelPart.update(left, ThreadPanelMessage.GotHoldsMessage({ message: { _tag: 'Opened' } })).model
    assert.deepStrictEqual(opened.holds, { open: true })
    assert.deepStrictEqual(onThread('t1', 'Fix login').holds, { open: false }, 'the other panel stays closed')
    assert.deepStrictEqual(ThreadPanelPart.update(opened, ThreadPanelMessage.GotHoldsMessage({ message: { _tag: 'Closed' } })).model.holds, { open: false })
    assert.deepStrictEqual(showThread(opened, { threadId: 't2', title: 'Other', choice: undefined, runId: '' }).holds, { open: false })
  })

  it('keep their own draft and run, and their subscriptions never share a key', () => {
    const left = onThread('t1', 'Fix login')
    const right = onThread('t1', 'Fix login')
    const typed = ThreadPanelPart.update(left, toView(ThreadViewMessage.UpdatedDraft({ value: 'only here' }))).model
    const followed = ThreadPanelPart.update(typed, ThreadPanelMessage.HeaderAsked({ ask: { _tag: 'FollowRun', runId: 'run-1' } })).model
    assert.deepInclude(followed.threadView, { draft: 'only here' })
    assert.strictEqual(followed.runControl.runId, 'run-1')
    assert.deepStrictEqual([right.threadView.draft, right.runControl.runId], ['', ''])
    const keys = [
      ...ThreadPanelPart.subscriptions(followed, message => message, 'p1'),
      ...ThreadPanelPart.subscriptions({ ...right, runControl: RunControlPart.init('run-1') }, message => message, 'p2'),
    ].map(subscription => subscription.key)
    assert.strictEqual(new Set(keys).size, keys.length, keys.join(' '))
    assert.includeMembers(keys, ['p1/runs:"run-1"', 'p2/runs:"run-1"', 'p1/messages:"t1",1,false', 'p2/messages:"t1",1,false'])
  })

  it('keeps the column width the handle asked for, inside 480 to 2400 px, per panel, and resets to the default', () => {
    const one = onThread('t1', 'One')
    const two = onThread('t2', 'Two')
    const wide = ThreadPanelPart.update(one, ThreadPanelMessage.ResizedColumn({ width: 5000 }))
    assert.strictEqual(wide.model.columnWidth, 2400, 'a drag past the widest stops there')
    assert.strictEqual(wide.commands[0]?.name, 'RememberColumn', 'the width is kept for the next panel')
    assert.strictEqual(ThreadPanelPart.update(one, ThreadPanelMessage.ResizedColumn({ width: 100 })).model.columnWidth, 480)
    assert.strictEqual(two.columnWidth, one.columnWidth, 'the other panel keeps its own width')
    assert.isNull(ThreadPanelPart.update(wide.model, ThreadPanelMessage.ResizedColumn({ width: null })).model.columnWidth, 'a reset is the default')
  })

  it('runs a queued row’s change through ChangeQueue, reads the queue again, and puts an edited message back in the box', () => {
    const idle = onThread('t1', 'Queue')
    const busy = ThreadPanelPart.update(idle, toView(ThreadViewMessage.StartedRun({ runId: 'run-1' }))).model
    const moved = ThreadPanelPart.update(busy, ThreadPanelMessage.ChangedQueue({ id: 'q3', change: { _tag: 'Move', index: 0 } }))
    assert.strictEqual(moved.commands[0]?.name, 'ChangeQueue')
    assert.deepStrictEqual(argsOf(moved.commands[0]), { threadId: 't1', id: 'q3', change: { _tag: 'Move', index: 0 }, busy: true })
    // The run-next arrow knows whether a turn runs: first in line then, sent at once otherwise.
    assert.deepInclude(argsOf(ThreadPanelPart.update(idle, ThreadPanelMessage.ChangedQueue({ id: 'q1', change: { _tag: 'RunNext' } })).commands[0]), {
      busy: false,
    })
    assert.deepStrictEqual(
      ThreadPanelPart.update(ThreadPanelPart.init().model, ThreadPanelMessage.ChangedQueue({ id: 'q1', change: { _tag: 'Remove' } })).commands,
      [],
    )

    const changed = ThreadPanelPart.update(busy, ThreadPanelMessage.QueueChanged({ error: '', edited: null })).model
    assert.strictEqual(changed.queue, busy.queue + 1, 'the queue part reads again')
    const typed = ThreadPanelPart.update(busy, toView(ThreadViewMessage.UpdatedDraft({ value: 'draft first' }))).model
    const edited = ThreadPanelPart.update(typed, ThreadPanelMessage.QueueChanged({ error: '', edited: 'then the tests' })).model
    assert.strictEqual(edited.threadView.draft, 'draft first\n\nthen the tests', 'an edit joins the draft, never replaces it')
    const refused = ThreadPanelPart.update(busy, ThreadPanelMessage.QueueChanged({ error: 'QueueFailure', edited: null })).model
    assert.strictEqual(refused.threadView.error, 'The queue did not change: QueueFailure')
  })
})
