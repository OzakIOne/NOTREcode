import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { KernelClient } from '../src/web/kernel-client.ts'
import { SceneKernel } from '@notrecode/web-testing/scenes/kernel'
import { pageThreadViews } from '@notrecode/web-plugin/thread-views'
import { RunControlMessage, RunControlPart } from '@notrecode/runs/web/run-control-part'
import { freshSince, showThread, ThreadPanelMessage, type ThreadPanelModel, ThreadPanelOut, ThreadPanelPart } from '@notrecode/threads/web/thread-panel-part'
import { MirroredWorks, ThreadViewMessage, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { emptyFacts } from '@notrecode/threads/facts'
import { composerAnswers } from '@notrecode/web-plugin/composer-answers'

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
  it('keeps the reading anchor when previous pages are discarded', () => {
    const place = { top: -500, messageId: 'm5', offset: 4 }
    const panel = ThreadPanelPart.update(onThread('t1', 'One'), ThreadPanelMessage.Scrolled({ threadId: 't1', place })).model
    const limit = ThreadViewPart.preferencesOf({ recentThreads: 0, toolCalls: undefined, busyEnter: undefined, fontSize: undefined })
    assert.deepStrictEqual(ThreadPanelPart.update(panel, toView(limit)).model.reading, place)
  })

  it('opens with the thread view’s read of who this page is, wrapped for the panel', () => {
    const opened = ThreadPanelPart.init()
    assert.deepStrictEqual(
      opened.commands.map(command => command.name),
      ['LoadContext'],
    )
    assert.isNull(opened.model.outbox)
  })

  // Owner 2026-12-14: a running subagent's thread read idle, with no turn of its own to follow.
  it('follows the CLI subagent a thread mirrors: working from its start while the thread runs no turn, never over its own turn', () => {
    const facts = { ...emptyFacts('sub'), parent: 'lead', state: 'working' as const, startedAt: 1_000 }
    assert.deepStrictEqual(MirroredWorks.of(facts), { state: 'working', since: 1_000 })
    assert.deepStrictEqual(MirroredWorks.of({ ...facts, state: 'failed', endedAt: 2_000 }), { state: 'failed', since: 1_000 })
    assert.isNull(MirroredWorks.of({ ...facts, state: 'idle', endedAt: 2_000 }), 'a settled subagent leaves the thread at rest')
    assert.isNull(MirroredWorks.of({ ...facts, parent: null }), 'a thread with no parent mirrors nothing')
    const model = onThread('sub', 'Map the plugin')
    const work = MirroredWorks.of(facts)
    const next = ThreadPanelPart.update(model, toView(ThreadViewMessage.ReceivedMirroredWork({ thread: 'sub', work })))
    assert.strictEqual(MirroredWorks.workingSince(next.model.threadView), 1_000)
    assert.isUndefined(MirroredWorks.workingSince({ ...next.model.threadView, runId: 'reply', busy: true }), "a reply's own turn is what the view follows")
    const other = ThreadPanelPart.update(model, toView(ThreadViewMessage.ReceivedMirroredWork({ thread: 'elsewhere', work })))
    assert.isNull(other.model.threadView.mirrored, "another thread's answer changes nothing")
  })

  // On a busy machine the first queued message of a new thread stayed off the page until the card's code came.
  it.effect('the first words of a new thread fetch the queue card, so a message queued behind the first shows at once', () =>
    Effect.gen(function* () {
      const views = pageThreadViews.of()
      yield* Effect.addFinalizer(() => Effect.sync(() => pageThreadViews.provide(views)))
      let fetched = 0
      pageThreadViews.provide({ ...views, prefetch: () => void fetched++ })
      const draft = onThread('', '')
      const chunksOf = (model: ThreadPanelModel) =>
        ThreadPanelPart.subscriptions(model, message => message, 'p1').find(each => each.key.startsWith('p1/first-turn-chunks'))
      assert.isUndefined(chunksOf(draft), 'an empty page fetches nothing')
      const typed = chunksOf({ ...draft, threadView: { ...draft.threadView, draft: 'Fix login' } })
      assert.isDefined(typed)
      const scene = yield* SceneKernel.make({ scene: 'first-turn-chunks', fixtures: [] })
      yield* Stream.runDrain(typed.stream).pipe(Effect.provideService(KernelClient, KernelClient.of(scene.client)))
      assert.strictEqual(fetched, 1)
    }).pipe(Effect.scoped),
  )

  // A panel keyed its composer by thread, so a new thread's first send took the field, its focus and its Undo away.
  it('a new thread that gets its id keeps its composer; another thread, or the next new one, gets its own', () => {
    const draft = onThread('', '')
    const created = ThreadPanelPart.update(
      draft,
      toView(ThreadViewMessage.CreatedThread({ threadId: 't1', title: 'Fix login', text: 'Fix login', correlationId: 'c1', posted: false })),
    ).model
    assert.strictEqual(created.threadView.threadId, 't1')
    assert.strictEqual(created.composerMount, draft.composerMount)
    const another = showThread(created, { threadId: 't2', title: 'Other', choice: undefined, runId: '' })
    const next = showThread(created, { threadId: '', title: '', choice: undefined, runId: '' })
    assert.notStrictEqual(another.composerMount, created.composerMount)
    assert.notStrictEqual(next.composerMount, created.composerMount)
  })

  it('a started turn resets the run control to that run', () => {
    const model = parkedRun(onThread('t1', 'Fix login'))
    const next = ThreadPanelPart.update(model, toView(ThreadViewMessage.StartedRun({ runId: 'run-2' })))
    assert.deepStrictEqual(next.model.runControl, RunControlPart.init('run-2'))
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

  it('files a person adds while the message box answers go to that answer; a page command’s files stay with the message', () => {
    const notes = new File(['all green'], 'notes.md', { type: 'text/markdown' })
    const to = { panel: 'p-answer-files', question: 'q-1' }
    const answering = ThreadPanelPart.update(onThread('t1', 'Fix login'), toView(ThreadViewMessage.GotAnswering({ as: 'codex', to }))).model
    const names = (step: ReturnType<typeof ThreadPanelPart.update>) => step.commands.map(command => command.name)
    const handed = () => composerAnswers.of('p-answer-files').current()
    // A docked question: its card takes them.
    assert.deepStrictEqual(names(ThreadPanelPart.update(answering, toView(ThreadViewMessage.GotFiles({ files: [notes], byPerson: true })))), [])
    assert.deepStrictEqual([handed().handed, handed().files], [1, [notes]])
    assert.deepStrictEqual(names(ThreadPanelPart.update(answering, ThreadPanelMessage.DroppedFiles({ files: [notes] }))), [])
    assert.strictEqual(handed().handed, 2)
    // Only a person answers: `page.composer.attach`, which an agent can run, reaches the message alone.
    assert.deepStrictEqual(names(ThreadPanelPart.update(answering, toView(ThreadViewMessage.GotFiles({ files: [notes] })))), ['ReadFiles'])
    assert.strictEqual(handed().handed, 2)
    // The run's own question keeps them in the panel.
    const question = { id: 'q-1', text: 'Which?', asker: 'codex', options: [], multiSelect: false, allowCustom: true }
    const own = { ...answering, runControl: { ...answering.runControl, question } }
    assert.deepStrictEqual(names(ThreadPanelPart.update(own, toView(ThreadViewMessage.GotFiles({ files: [notes], byPerson: true })))), [
      'questions/UploadAnswer',
    ])
    assert.strictEqual(handed().handed, 2)
    // The chip closed: a message again.
    const closed = ThreadPanelPart.update(answering, toView(ThreadViewMessage.GotAnswering({ as: '', to: { ...to, question: '' } }))).model
    assert.deepStrictEqual(names(ThreadPanelPart.update(closed, ThreadPanelMessage.DroppedFiles({ files: [notes] }))), ['ReadFiles'])
  })

  it('counts the messages with words that arrived since the reader left the newest one, not tool calls and not older pages', () => {
    const person = { id: 'local', kind: 'human' as const, installation: null }
    const message = (seq: number, parts: ThreadPanelModel['threadView']['messages'][number]['parts']) => ({
      id: `m${String(seq)}`,
      thread: 't1',
      seq,
      parts,
      author: person,
      onBehalfOf: null,
      correlationId: `c${String(seq)}`,
      at: 0,
    })
    const words = (seq: number) => message(seq, [{ _tag: 'Text', text: 'Words.' }])
    const holding = (model: ThreadPanelModel, messages: ThreadPanelModel['threadView']['messages']): ThreadPanelModel => ({
      ...model,
      threadView: { ...model.threadView, messages },
    })
    const scrolled = (model: ThreadPanelModel, top: number) =>
      ThreadPanelPart.update(model, ThreadPanelMessage.Scrolled({ threadId: 't1', place: { top, messageId: null, offset: 0 } })).model
    const away = scrolled(holding(onThread('t1', 'Fix login'), [words(5), words(6)]), -500)
    assert.strictEqual(freshSince(away), 0)
    const later = holding(away, [words(4), words(5), words(6), words(7), message(8, []), words(9)])
    assert.strictEqual(freshSince(scrolled(later, -700)), 2, 'scrolling on keeps the place the reader left from')
    assert.strictEqual(freshSince(scrolled(later, 0)), 0, 'back at the newest message')
    const unloaded = scrolled(onThread('t1', 'Fix login'), -500)
    assert.strictEqual(freshSince(holding(unloaded, [words(1), words(2)])), 0, 'a place restored before the messages loaded counts none of them')
  })

  it('a turn a header child started is the one the header follows', () => {
    const next = ThreadPanelPart.update(parkedRun(onThread('t1', 'Fix login')), ThreadPanelMessage.HeaderAsked({ ask: { _tag: 'FollowRun', runId: 'run-3' } }))
    assert.deepStrictEqual(next.model.runControl, RunControlPart.init('run-3'))
  })

  it('opening another thread resets the run, keeps its model and effort choice, and follows a handoff’s run', () => {
    const model = parkedRun(onThread('t1', 'Fix login'))
    const other = showThread(model, { threadId: 't2', title: 'Other', choice: { id: 'reviewer', model: 'scripted/alt', effort: 'high' }, runId: 'run-9' })
    assert.deepStrictEqual(other.runControl, RunControlPart.init('run-9'))
    assert.deepInclude(other.threadView, { threadId: 't2', title: 'Other', agent: { id: 'reviewer', model: 'scripted/alt' }, effort: 'high' })
    assert.strictEqual(showThread(model, { threadId: 't3', title: 'Plain', choice: undefined, runId: '' }).threadView.effort, '')
  })

  it('Created and PaletteAsked each reach the outbox once, and the next update clears it', () => {
    const fresh = { ...ThreadPanelPart.init().model, threadView: { ...ThreadPanelPart.init().model.threadView, draft: 'New topic' } }
    const asks: ReadonlyArray<readonly [ThreadPanelModel, ThreadPanelMessage, ThreadPanelModel['outbox']]> = [
      [
        fresh,
        toView(ThreadViewMessage.CreatedThread({ threadId: 't9', title: 'New topic', text: 'New topic', correlationId: '', posted: false })),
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
    assert.includeMembers(keys, ['p1/runs:"run-1"', 'p2/runs:"run-1"', 'p1/messages:"t1",1,false,0,0', 'p2/messages:"t1",1,false,0,0'])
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

    const paused = ThreadPanelPart.update(busy, ThreadPanelMessage.PausedQueue({ paused: true }))
    assert.strictEqual(paused.commands[0]?.name, 'PauseQueue')
    assert.deepStrictEqual(argsOf(paused.commands[0]), { threadId: 't1', paused: true })

    const changed = ThreadPanelPart.update(busy, ThreadPanelMessage.QueueChanged({ error: '', edited: null, sent: null, sending: null })).model
    assert.strictEqual(changed.queue, busy.queue + 1, 'the queue part reads again')
    const typed = ThreadPanelPart.update(busy, toView(ThreadViewMessage.UpdatedDraft({ value: 'draft first' }))).model
    const edited = ThreadPanelPart.update(
      typed,
      ThreadPanelMessage.QueueChanged({ error: '', edited: { text: 'then the tests', files: [], place: 4 }, sent: null, sending: null }),
    ).model
    assert.strictEqual(edited.threadView.draft, 'draft first\n\nthen the tests', 'an edit joins the draft, never replaces it')
    const refused = ThreadPanelPart.update(busy, ThreadPanelMessage.QueueChanged({ error: 'QueueFailure', edited: null, sent: null, sending: null })).model
    assert.strictEqual(refused.threadView.error, 'The queue did not change: QueueFailure')
  })

  // Owner 2026-12-24: Send now on a queued row answered nothing until the server did, 12 s on a busy one.
  it('Send now on a queued row answers before the server does, once, and then follows the message it posted', () => {
    const idle = onThread('t1', 'Queue')
    const busy = ThreadPanelPart.update(idle, toView(ThreadViewMessage.StartedRun({ runId: 'run-1' }))).model
    const press = ThreadPanelMessage.ChangedQueue({ id: 'q2', change: { _tag: 'SendNow' } })
    const pressed = ThreadPanelPart.update(busy, press)
    assert.strictEqual(pressed.model.threadView.steers.q2?.taking, 'sending', 'the row says so in the same update')
    assert.deepStrictEqual(
      pressed.commands.map(command => command.name),
      ['ChangeQueue', 'AwaitSteer'],
    )
    assert.deepStrictEqual(ThreadPanelPart.update(pressed.model, press).commands, [], 'a second press sends nothing twice')

    const answer = { error: '', edited: null, sending: 'q2' }
    const steered = ThreadPanelPart.update(pressed.model, ThreadPanelMessage.QueueChanged({ ...answer, sent: { sent: true, posted: 'm-9' } }))
    assert.include(
      steered.commands.map(command => command.name),
      'TakeSteer',
      'the posted message interrupts as the one under a sent message does',
    )
    assert.strictEqual(steered.model.threadView.steers['m-9']?.taking, 'sending')

    const nothing = ThreadPanelPart.update(pressed.model, ThreadPanelMessage.QueueChanged({ ...answer, sent: { sent: false, posted: null } }))
    assert.isUndefined(nothing.model.threadView.steers.q2, 'a row that was already gone says nothing')
  })

  it('a refused Send now says why in its row, not above the composer', () => {
    const idle = onThread('t1', 'Queue')
    const busy = ThreadPanelPart.update(idle, toView(ThreadViewMessage.StartedRun({ runId: 'run-1' }))).model
    const pressed = ThreadPanelPart.update(busy, ThreadPanelMessage.ChangedQueue({ id: 'q2', change: { _tag: 'SendNow' } })).model
    const refused = ThreadPanelPart.update(
      pressed,
      ThreadPanelMessage.QueueChanged({ error: 'the turn takes no pictures', edited: null, sent: null, sending: 'q2' }),
    ).model
    assert.isUndefined(refused.threadView.steers.q2?.taking)
    assert.strictEqual(refused.threadView.steers.q2?.refused, 'Still queued: the turn takes no pictures')
    assert.strictEqual(refused.threadView.error, '')
  })
})

describe('Retry runs the failed turn again through runs.retry', () => {
  const failedRun = { ...RunControlPart.init('run-1'), state: 'failed', reason: 'ModelError: boom' }

  it('an accepted retry clears the failure and the thread works again under the same run', () => {
    const panel = ThreadPanelPart.init().model
    const failed = { ...panel, runControl: { ...failedRun, answering: true }, threadView: { ...panel.threadView, threadId: 't1', runId: 'run-1' } }
    const retried = ThreadPanelPart.update(
      failed,
      ThreadPanelMessage.GotRunControlMessage({ message: RunControlMessage.Retried({ runId: 'run-1', state: 'running' }) }),
    ).model
    assert.strictEqual(retried.runControl.state, 'running')
    assert.strictEqual(retried.runControl.reason, '')
    assert.isFalse(retried.runControl.answering)
    assert.isTrue(retried.threadView.busy)
    assert.strictEqual(retried.threadView.runId, 'run-1')
  })
})

describe('one working signal while a call waits for approval (dogfood 2026-12-04 #6)', () => {
  it('an approval answered turns the parked call back into a running one, so the Working signals return while it runs', () => {
    const panel = ThreadPanelPart.init().model
    const parkedPanel = {
      ...panel,
      runControl: { ...RunControlPart.init('run-1'), state: 'waitingApproval' },
      threadView: { ...panel.threadView, threadId: 't1', runId: 'run-1', busy: true, toolStatus: { c1: 'approval' as const } },
    }
    const lifecycle = (state: 'running' | 'waitingApproval') =>
      ThreadPanelMessage.GotRunControlMessage({
        message: RunControlMessage.ReceivedRunEvent({
          event: { cursor: 1, runId: 'run-1', at: 1, event: { _tag: 'Lifecycle', state, reason: null, pendingApproval: null } },
        }),
      })
    assert.deepStrictEqual(ThreadPanelPart.update(parkedPanel, lifecycle('running')).model.threadView.toolStatus, { c1: 'running' })
    const fresh = { ...parkedPanel, runControl: { ...parkedPanel.runControl, state: 'running' } }
    assert.deepStrictEqual(ThreadPanelPart.update(fresh, lifecycle('running')).model.threadView.toolStatus, { c1: 'approval' }, 'only the answer moves it')
  })
})

describe('a run parked until an event arrives is not at work', () => {
  const waitingRun = (pendingWait: { key: string; kind: 'event' | 'child'; until: null; event: string | null }) => {
    const panel = ThreadPanelPart.init().model
    const running = {
      ...panel,
      runControl: { ...RunControlPart.init('run-1'), state: 'running' },
      threadView: { ...panel.threadView, threadId: 't1', runId: 'run-1', busy: true },
    }
    const event = { _tag: 'Lifecycle' as const, state: 'waiting' as const, reason: null, pendingApproval: null, pendingWait }
    return ThreadPanelPart.update(
      running,
      ThreadPanelMessage.GotRunControlMessage({ message: RunControlMessage.ReceivedRunEvent({ event: { cursor: 1, runId: 'run-1', at: 1, event } }) }),
    ).model.threadView
  }

  it('the timeline draws no Working clock while a review waits for its decision', () => {
    assert.isTrue(waitingRun({ key: 'wait:1', kind: 'event', until: null, event: 'review:run-1-r1' }).waitingOut)
  })

  it('a wait for a child run keeps it: the child works', () => {
    assert.isFalse(waitingRun({ key: 'wait:2', kind: 'child', until: null, event: null }).waitingOut)
  })
})
