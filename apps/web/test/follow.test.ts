// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import { replayStepsReady } from '@notrecode/threads/web/thread-view-part'
import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { Effect } from 'effect'
import { pageActions } from '../src/web/shell-actions.ts'
import { type ShellBodyRequirements, ShellLayout } from '../src/web/shell/shell-layout.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { makeShellSubscriptions } from '../src/web/shell/shell-subscriptions.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { commandMessages, shellUpdate } from './fixtures/shell-root.ts'

/**
 * Follow mode (M2, D2/D3/D7): the focused thread tab tracks where a participant is, never the follower's layout. The
 * frame, its tag and what ends a follow are presence's (`plugins/presence/test/follow.test.ts`).
 */
describe('following a participant', () => {
  const update = shellUpdate()
  const started = () => update.init('').model
  const followed = (model: ShellModel) => update.update(model, ShellMessage.Followed({ participant: 'alice', name: 'Alice', color: 'green' })).model
  const named = (step: ReturnType<typeof update.update>) =>
    step.commands
      .flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, command.args] as const]))
      .filter(([name]) => name === 'RevealFollowed')
  const panelIds = (model: ShellModel) => Object.keys(model.panels.layout.panels).sort()

  it('a move to another thread shows it in the focused tab and scrolls to the anchor, without changing the layout', () => {
    const following = followed(started())
    assert.deepStrictEqual(following.follow, { participant: 'alice', name: 'Alice', color: 'green', folded: false })
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-40', shared: null }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2', 'the focused tab shows the thread alice is on')
    assert.deepStrictEqual(panelIds(moved.model), panelIds(following), 'no tab or split was added (D2)')
    assert.deepStrictEqual(named(moved), [['RevealFollowed', { messageId: 'm-40' }]])

    const scrolled = update.update(moved.model, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-41', shared: null }))
    assert.deepStrictEqual(named(scrolled), [['RevealFollowed', { messageId: 'm-41' }]], 'a move inside the thread only scrolls')
    assert.strictEqual(
      update.update(moved.model, ShellMessage.FollowMoved({ thread: null, panel: null, anchor: null, shared: null })).model,
      moved.model,
      'nowhere moves nothing',
    )
  })

  it('a move into a shared panel is kept for the view of it open here, opens no panel, and a move out of one forgets it', () => {
    const following = followed(started())
    const board = { kind: 'whiteboard', id: 'board-1' }
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'shared', anchor: null, shared: board }))
    assert.deepStrictEqual(moved.model.follow?.shared, board, 'the board alice is on, for the boards panel already open')
    assert.deepStrictEqual(panelIds(moved.model), panelIds(following), 'no boards panel opened for it (D2)')
    assert.deepStrictEqual(named(moved), [], 'a board has no message to scroll to')
    const left = update.update(moved.model, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-3', shared: null }))
    assert.isUndefined(left.model.follow?.shared, 'back in the thread, no board is followed')
    assert.strictEqual(left.model.follow?.participant, 'alice')
  })

  // ^pgphn4vw: a phone shows one pane; the board panel open behind the thread is offered, and Show brings it forward.
  it('on a phone, a board panel kept behind the thread is offered, and Show brings that tab forward and keeps following', () => {
    const base = started()
    const layout = base.panels.layout
    const groupId = layout.active ?? Object.keys(layout.groups)[0] ?? ''
    const group = layout.groups[groupId]
    assert.isDefined(group)
    if (group === undefined) return
    const threadTab = group.active
    const withBoard: ShellModel = {
      ...base,
      panels: {
        ...base.panels,
        phone: true,
        layout: {
          ...layout,
          panels: { ...layout.panels, pw: { id: 'pw', kind: 'whiteboard', params: {}, title: 'Sign-up form' } },
          groups: { ...layout.groups, [groupId]: { ...group, panels: [...group.panels, 'pw'], active: threadTab } },
        },
      },
    }
    const board = { kind: 'whiteboard', id: 'board-1' }
    const following = update.update(followed(withBoard), ShellMessage.FollowMoved({ thread: null, panel: 'shared', anchor: null, shared: board })).model
    assert.deepStrictEqual(ShellRead.followShow(following), { panel: 'pw', title: 'Sign-up form' })
    assert.isNull(ShellRead.followShow({ ...following, panels: { ...following.panels, phone: false } }), 'a desktop shows several panes')
    assert.isNull(ShellRead.followShow(followed(withBoard)), 'nothing shared, nothing offered')

    const shown = update.update(following, ShellMessage.ShowedFollowed()).model
    assert.strictEqual(shown.panels.layout.groups[groupId]?.active, 'pw', 'the board tab comes forward')
    assert.deepStrictEqual(Object.keys(shown.panels.layout.panels).sort(), Object.keys(following.panels.layout.panels).sort(), 'no panel opened (D2)')
    assert.strictEqual(shown.follow?.participant, 'alice', 'Show keeps the follow')
    assert.isNull(ShellRead.followShow(shown), 'shown, it is offered no more')
  })

  it('the fold control tucks the tag away and keeps following; the status bar’s chip brings the tag back', () => {
    const following = followed(started())
    assert.isFalse(following.follow?.folded ?? true, 'a new follow shows its tag')
    const folded = update.update(following, ShellMessage.FoldedFollow()).model
    assert.strictEqual(folded.follow?.folded, true)
    assert.deepStrictEqual(folded.follow?.participant, 'alice', 'a tucked tag still follows her')
    const restored = update.update(folded, ShellMessage.RestoredFollow()).model
    assert.strictEqual(restored.follow?.folded, false)
    assert.strictEqual(update.update(started(), ShellMessage.RestoredFollow()).model.follow, null, 'nothing to bring back')
  })

  it('an own input ends it at once, with no Resume toast; a stopped follow moves nothing', () => {
    const following = followed(started())
    const stopped = update.update(following, ShellMessage.InterruptedFollow()).model
    assert.isNull(stopped.follow, 'the frame goes: that is the feedback (Figma, tldraw)')
    const ignored = update.update(stopped, ShellMessage.FollowMoved({ thread: 't9', panel: 'thread', anchor: 'm-1', shared: null }))
    assert.deepStrictEqual(named(ignored), [])
    assert.notStrictEqual(ShellRead.currentThreadId(ignored.model), 't9')
    assert.isNull(update.update(following, ShellMessage.Unfollowed()).model.follow)
    assert.deepStrictEqual(update.update(started(), ShellMessage.Followed({ participant: 'bob', name: 'Bob' })).model.follow, {
      participant: 'bob',
      name: 'Bob',
      color: null,
      folded: false,
    })
  })
})

describe('following someone who replays', () => {
  const update = shellUpdate()
  const named = (step: ReturnType<typeof update.update>) =>
    step.commands
      .flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, command.args] as const]))
      .filter(([name]) => name === 'RevealFollowed')

  it('following someone who replays opens the same replay at their playhead, never a scroll', async () => {
    // The replay's steps are a chunk of their own: a page fetches it with the first event, this test before it.
    await Effect.runPromise(replayStepsReady)
    const following = update.update(update.init('').model, ShellMessage.Followed({ participant: 'alice', name: 'Alice' })).model
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'replay', anchor: 'm-7:call-1', shared: null }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2')
    assert.deepStrictEqual(named(moved), [], 'a playhead is not a message to scroll to')
    const presented = moved.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'PresentReplay' ? [command.args] : []))
    assert.deepStrictEqual(presented, [{ participant: 'alice', name: 'Alice', at: 'm-7:call-1' }])
    const replaying = update.update(moved.model, ShellMessage.FollowReplayed({ participant: 'alice', name: 'Alice', at: 'm-7:call-1' }))
    const view = replaying.model.threads[replaying.model.currentPanel]?.threadView
    assert.strictEqual(view?.scrub?.status, 'loading')
    assert.deepStrictEqual(view?.scrub?.follow, { participant: 'alice', name: 'Alice', at: 'm-7:call-1', detached: false })
  })
})

describe('following an agent’s live work (owner round 40 council)', () => {
  const update = shellUpdate()

  it('each tool call the agent makes opens its row in the focused tab and scrolls to it: its diff, command or output', () => {
    const following = update.update(update.init('').model, ShellMessage.Followed({ participant: 'run:r1', name: 'agent r1' })).model
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'tool', anchor: 'call-7', shared: null }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2', 'the tab shows the thread the agent works in')
    const presented = moved.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'PresentTool' ? [command.args] : []))
    assert.deepStrictEqual(presented, [{ callId: 'call-7' }])
    const shown = update.update(moved.model, ShellMessage.FollowToolShown({ callId: 'call-7' }))
    assert.include(shown.model.threads[shown.model.currentPanel]?.threadView.expanded ?? [], 'call-7', 'the tool row is open')
    const revealed = shown.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'RevealCall' ? [command.args] : []))
    assert.deepStrictEqual(revealed, [{ root: 'thread-scroll', callId: 'call-7' }])
  })
})

describe('following an agent by its identity (M38, D102)', () => {
  const registry = createRegistry<ShellBodyRequirements>()
  ShellLayout.registerKinds(registry)
  const shellActions = makeShellActions(Effect.succeed(pageActions))
  const dialogs = makeDialogHost()
  const shell = makeShellUpdate({ registry, shellActions, dialogs })
  const subscriptions = makeShellSubscriptions({ shell, registry, shellActions, dialogs, loadPluginUi: () => Effect.die('no plugin UI in this test') })
  const identity = 'agent:didi@did:key:z6Mkinstall'
  const followKey = (model: ShellModel) => subscriptions(model).find(each => each.name === 'follow')?.key
  const followFrom = (thread: string) =>
    commandMessages('presence.follow', shell.init('').model, { participant: identity, name: 'Didi', thread }).reduce(
      (model, message) => shell.update(model, message).model,
      shell.init('').model,
    )

  it('keeps the thread the agent was followed from, so the server follows its runs there, the next one included', () => {
    const following = followFrom('t1')
    assert.deepStrictEqual(following.follow, { participant: identity, name: 'Didi', color: null, folded: false, thread: 't1' })
    assert.notStrictEqual(followKey(following), followKey(followFrom('t2')), 'following it from another thread is another follow')
    assert.include(followKey(following) ?? '', 't1')
  })

  it('a person, or a `run:<id>` from an older client, is followed as before, with no thread', () => {
    const run = shell.update(shell.init('').model, ShellMessage.Followed({ participant: 'run:r1', name: 'agent r1' })).model
    assert.deepStrictEqual(run.follow, { participant: 'run:r1', name: 'agent r1', color: null, folded: false })
  })
})
