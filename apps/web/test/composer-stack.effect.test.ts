// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LiveWork, LiveWorkEvents, LiveWorkMessage } from '../src/web/views/live-work-component.ts'
import { DragQueued, Queue, QueueEvents, QueueMessage } from '../src/web/views/queue-component.ts'

/**
 * DSH's stack above the composer card (owner round 5): the Working row of the running turn and the queue (the goals
 * plugin's Ongoing Goal row is `plugins/goals/test/goal-row.effect.test.ts`). Each row's action is its own message or Command: a queued row emits the `QueueChange` the panel runs as
 * `page.thread.queue`, so a click, a key, a drag and a driver change the queue the same way.
 */

const queued = (id: string, text: string) => ({ id, threadId: 't1', text, createdAt: 0 })
const three = [queued('q1', 'first'), queued('q2', 'second'), queued('q3', 'third')]
const row = (id: string) => Locator.attr('data-queued', id)
const act = (id: string, part: string) => Locator.inside(row(id), Locator.attr('data-queue-action', part))
const list = Locator.attr('data-part', 'queue-list')

const loadedQueue = (busy: boolean) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy })
    assert.deepStrictEqual(s.subscriptions, [Subscription.keyOf('queue', ['t1', 'v1'])])
    s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: three })).expectMount(DragQueued({}))
    return s
  })

describe('the queue in the composer stack', () => {
  it.effect('says how many wait and that the top runs first, and folds', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(true)
      s.expect(Locator.attr('data-part', 'queue-header')).toHaveText(/3 queued.*top runs first/u)
      s.expect(Locator.attr('data-queued')).toHaveCount(3)
      s.click(Locator.attr('data-part', 'queue-header')).expect(Locator.attr('data-queued')).toHaveCount(0)
      s.expect(Locator.attr('data-part', 'queue-header')).toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('a drag to the top draws the new order at once and emits the move', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(true)
      // The handle's pointer reports where the row would land: the line shows above the first row.
      s.mounted(DragQueued, { _tag: 'Over', id: 'q3', index: 0 })
      s.expect(row('q3')).toHaveAttribute('data-dragging', 'true')
      s.expect(row('q1')).toHaveAttribute('data-drop', 'before')
      s.mounted(DragQueued, { _tag: 'Drop', id: 'q3', index: 0 }).emitted(QueueEvents.Change({ id: 'q3', change: { _tag: 'Move', index: 0 } }))
      s.expect(list).toHaveText(/third.*first.*second/u)
      s.expect(row('q3')).toHaveAttribute('data-dragging', 'false')
      // A drop where it started, or a cancelled touch, moves nothing.
      s.mounted(DragQueued, { _tag: 'Over', id: 'q1', index: 1 }).mounted(DragQueued, { _tag: 'Cancel' })
      s.expect(row('q1')).toHaveAttribute('data-dragging', 'false')
    }),
  )

  it.effect('↑ ↓ and Alt+↑/↓ move a row; edit, delete, send now and run next each emit their change', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(true)
      s.expect(act('q1', 'up')).toBeDisabled()
      s.expect(act('q3', 'down')).toBeDisabled()
      s.click(act('q2', 'up')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'Move', index: 0 } }))
      s.expect(list).toHaveText(/second.*first.*third/u)
      s.click(act('q2', 'down')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'Move', index: 1 } }))
      s.keydown(row('q3'), 'ArrowUp', { alt: true })
        .expectDefaultPrevented()
        .emitted(QueueEvents.Change({ id: 'q3', change: { _tag: 'Move', index: 1 } }))
      // Without Alt the row keeps the arrow keys for the page.
      s.keydown(row('q3'), 'ArrowUp').expectIgnored()
      s.click(act('q1', 'edit')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'Edit' } }))
      s.click(act('q1', 'remove')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'Remove' } }))
      s.click(act('q1', 'send-now')).emitted(QueueEvents.Change({ id: 'q1', change: { _tag: 'SendNow' } }))
      s.click(act('q2', 'run-next')).emitted(QueueEvents.Change({ id: 'q2', change: { _tag: 'RunNext' } }))
      // The panel reads the queue again after a change: the stored order wins over the drawn one.
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [three[1]!, three[2]!] }))
      s.expect(Locator.attr('data-queued')).toHaveCount(2)
    }),
  )

  it.effect('with no turn running, send now has nothing to steer and run next sends', () =>
    Effect.gen(function* () {
      const s = yield* loadedQueue(false)
      s.expect(act('q1', 'send-now')).toBeDisabled()
      s.expect(act('q1', 'run-next')).toBeDisabled(false)
      s.expect(act('q1', 'run-next')).toHaveAttribute('data-tip', 'Send')
    }),
  )

  it.effect('an empty queue draws nothing but its anchor', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Queue, { threadId: 't1', version: 'v1', busy: false })
      s.subscription(Subscription.keyOf('queue', ['t1', 'v1']), QueueMessage.Loaded({ messages: [] }))
      s.expect(Locator.attr('data-part', 'queue-header')).toBeAbsent()
    }),
  )
})

describe('the Working row', () => {
  it.effect("names the running call with the turn's duration, unfolds into the steps, and opens Runs", () =>
    Effect.gen(function* () {
      // `since` is the timeline's own start of the turn (its "Working for" line): the row counts from it, not from the run.
      const s = yield* HtmlScene.make(LiveWork, { threadId: 't1', runId: 'r1', busy: true, since: 1_000 })
      assert.includeMembers([...s.subscriptions], [Subscription.keyOf('calls', ['t1']), Subscription.keyOf('turn', ['r1']), 'tick'])
      const turn = Subscription.keyOf('calls', ['t1'])
      // The first call can arrive before the run's start is read: the start then fills in under it.
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c0', tool: 'fs.glob', detail: 'Fs glob *.md', at: 1_500 }))
      s.subscription(Subscription.keyOf('turn', ['r1']), LiveWorkMessage.TurnStarted({ runId: 'r1', startedAt: 1_400 }))
      s.subscription(turn, LiveWorkMessage.Finished({ runId: 'r1', callId: 'c0', failed: false, at: 1_800 }))
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c1', tool: 'fs.read', detail: 'Fs read README.md', at: 2_000 }))
      s.subscription(turn, LiveWorkMessage.Finished({ runId: 'r1', callId: 'c1', failed: false, at: 3_000 }))
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c2', tool: 'shell.exec', detail: 'pnpm exec vitest run', at: 4_000 }))
      s.expect(Locator.attr('data-part', 'working-detail')).toHaveText('pnpm exec vitest run')
      // The turn's time moves with each tick, the same clock as the timeline's "Working for": 5 s, then 57 s, while the
      // call that started at 4 s has run only 2 s (round 2's dock read 0s beside "Working for 6s").
      s.subscription('tick', LiveWorkMessage.Ticked({ now: 6_000 }))
      s.expect(Locator.attr('data-part', 'working-duration')).toHaveText('5s')
      s.subscription('tick', LiveWorkMessage.Ticked({ now: 58_000 }))
      s.expect(Locator.attr('data-part', 'working-duration')).toHaveText('57s')
      s.click(Locator.attr('data-part', 'working-toggle'))
      s.expect(Locator.attr('data-step', 'c0')).toHaveAttribute('data-status', 'done')
      s.expect(Locator.attr('data-step', 'c1')).toHaveAttribute('data-status', 'done')
      s.expect(Locator.attr('data-step', 'c1')).toHaveText(/Fs read.*README\.md.*1s/u)
      s.expect(Locator.attr('data-step', 'c2')).toHaveAttribute('data-status', 'running')
      s.subscription(turn, LiveWorkMessage.Finished({ runId: 'r1', callId: 'c2', failed: true, at: 58_000 }))
      s.expect(Locator.attr('data-step', 'c2')).toHaveAttribute('data-status', 'failed')
      s.expect(Locator.attr('data-part', 'working-duration')).toHaveText('57s')
      s.click(Locator.attr('data-live-action', 'runs')).emitted(LiveWorkEvents.Open({ kind: 'runs', params: {} }))
    }),
  )

  it.effect('a call parked on an approval marks the row, so the stack above the composer may grow for it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LiveWork, { threadId: 't1', runId: 'r1', busy: true, since: 0 })
      const turn = Subscription.keyOf('calls', ['t1'])
      s.subscription(turn, LiveWorkMessage.Called({ runId: 'r1', callId: 'c0', tool: 'demo.write', detail: 'Demo write', at: 1_500 }))
      s.expect(Locator.attr('data-dock-approval', '')).toBeAbsent()
      s.subscription(turn, LiveWorkMessage.Parked({ runId: 'r1', callId: 'c0' }))
      s.expect(Locator.attr('data-part', 'working')).toHaveAttribute('data-dock-approval', '')
    }),
  )

  it.effect('no turn running: no Working row, no turn watch, no tick', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LiveWork, { threadId: 't1', runId: 'r1', busy: false, since: 0 })
      s.expect(Locator.attr('data-part', 'working')).toBeAbsent()
      assert.deepStrictEqual(s.subscriptions, [Subscription.keyOf('calls', ['t1'])])
    }),
  )
})
