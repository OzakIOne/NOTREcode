import { assert, describe, it } from '@effect/vitest'
import { agentStopBackgroundCommand } from '@notrecode/agent-loop/contracts'
import { BackgroundOutputNotice, backgroundOutputKind } from '../src/background-output-notice.ts'
import { wordsOf } from '../src/output-guard.ts'

/**
 * The person's own notice about a background command whose output grows too large (`backgroundOutputPersonNotice`, off by
 * default). The agent's steer text is not touched by it: `wordsOf` keeps the words a running turn reads.
 */

const writing = BackgroundOutputNotice.words({
  threadTitle: 'Nightly fixes',
  recipient: 'user:local',
  callId: 'toolu_1',
  taskId: 'task-1',
  name: 'tail -f build.log',
  size: 1_073_741_824,
  state: 'writing',
})

describe('background output notice', () => {
  it('offers one Stop action, bound to agent.stopBackgroundCommand with the thread and the call id', () => {
    const [stop] = backgroundOutputKind.definition.actions ?? []
    assert.isDefined(stop)
    assert.strictEqual(stop?.target.id, agentStopBackgroundCommand.id)
    assert.deepStrictEqual(stop?.fixed({ kind: 'background-command', id: 'toolu_1', thread: 'thread-9' }), { threadId: 'thread-9', id: 'toolu_1' })
    assert.deepStrictEqual(
      (backgroundOutputKind.definition.actions ?? []).map(action => action.descriptor.id),
      ['stop'],
    )
  })

  it('says the command is writing a lot of output, with its thread title, and offers Stop only while it writes', () => {
    assert.strictEqual(writing.title, 'A background command in "Nightly fixes" is writing a lot of output')
    assert.deepStrictEqual(
      writing.actions.map(action => action.id),
      ['stop'],
    )
    assert.strictEqual(writing.urgency, 'warning')
    for (const state of ['stopped', 'ended', 'unstopped'] as const) {
      const after = BackgroundOutputNotice.words({
        threadTitle: 'Nightly fixes',
        recipient: 'user:local',
        callId: 'toolu_1',
        taskId: 'task-1',
        name: 'tail -f build.log',
        size: 1,
        state,
        reason: 'why',
      })
      assert.deepStrictEqual(after.actions, [])
      assert.isUndefined(after.urgency)
    }
  })

  it('says what ended it: Claude Code confirmed the stop, the command ended by itself, or the stop failed with its reason', () => {
    const base = { threadTitle: 'Nightly fixes', recipient: 'user:local', callId: 'toolu_1', taskId: 'task-1', name: 'tail -f build.log', size: 1 }
    assert.include(BackgroundOutputNotice.words({ ...base, state: 'stopped' }).body, 'Claude Code confirmed')
    assert.include(BackgroundOutputNotice.words({ ...base, state: 'ended' }).title, 'ended by itself')
    const failed = BackgroundOutputNotice.words({ ...base, state: 'unstopped', reason: 'Claude Code did not say that it ended.' })
    assert.include(failed.title, 'could not be stopped')
    assert.include(failed.body, 'Claude Code did not say that it ended.')
  })

  it('keys one row per thread and call, so an update replaces the notice it follows', () => {
    assert.strictEqual(BackgroundOutputNotice.key({ threadId: 'thread-9', callId: 'toolu_1' }), 'agent-runtimes.background-output:thread-9:toolu_1')
  })

  it('is on only when the setting says so, and off when it is absent', () => {
    assert.isFalse(BackgroundOutputNotice.on({}))
    assert.isFalse(BackgroundOutputNotice.on({ backgroundOutputPersonNotice: false }))
    assert.isTrue(BackgroundOutputNotice.on({ backgroundOutputPersonNotice: true }))
  })

  it('leaves the steer text the running turn reads as it was', () => {
    const text = wordsOf(
      { owner: { threadId: 'thread-1', user: { id: 'user:local', kind: 'human' } }, taskId: 'task-1', name: 'Print the log', file: '/tmp/out', size: 2_048 },
      'Nightly',
    )
    assert.strictEqual(
      text,
      'The background command "Print the log" of "Nightly" (thread:thread-1) has written 2.0 KiB to `/tmp/out`. If nobody needs that much output, stop the command first, then empty the file. Do not print the file: a command that prints it writes it all again.',
    )
  })
})
