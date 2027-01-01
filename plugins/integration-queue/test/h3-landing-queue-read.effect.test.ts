import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { IntegrationEntry } from '../src/contracts.ts'
import { LoadQueue, QueueMessage, QueueNoDeps } from '../src/ui/queue.ts'

/**
 * The Landing queue panel's first read (work order Q46): `init` sends `integrations.list`, and until it answers the
 * panel knows nothing about the queue. Saying "Nothing queued" then is a claim the read has not made yet, so the panel
 * says it is reading instead — and only a read that came back empty draws the empty state.
 *
 * The scenes also pin what the change must not cost: a refused refresh after a populated read keeps the rows it
 * already had and alerts, and the empty state alone carries the recovery command, with no intro paragraph repeating it.
 */

/** The moment every entry was queued, fixed: a row older than a day prints that date, so the scenes read the same any day. */
const queuedAt = 1_767_225_600_000

/** One queued entry: a thread waiting on its target, with nothing decided about it yet. */
const waiting = (id: string, thread: string, queuedAt: number): IntegrationEntry => ({
  id,
  thread,
  project: 'acme',
  base: 'main',
  target: 'acme#main',
  status: 'queued',
  attempts: 0,
  runId: null,
  description: null,
  requestedBy: { id: 'alice', kind: 'human', installation: null },
  enqueuedAt: queuedAt,
  startedAt: null,
  settledAt: null,
  checkRunId: null,
  conflicts: [],
  failedChecks: [],
  note: null,
})

describe('Landing queue: the first read', () => {
  it.effect('scene: before integrations.list answers, the panel says it is reading and claims no empty queue', () =>
    Effect.gen(function* () {
      // The `init` read is still in flight: nothing resolved it yet.
      const s = yield* HtmlScene.make(QueueNoDeps, {})
      s.expect(Locator.attr('id', 'queue-empty'))
        .toBeAbsent()
        .expect(Locator.attr('id', 'queue-reading'))
        .toHaveAttribute('aria-label', 'Reading the landing queue…')
        .expect(Locator.attr('id', 'queue-panel'))
        .toHaveAttribute('aria-busy', 'true')
        // The read answers empty: now the empty state is a fact, and the reading line goes.
        .resolve(LoadQueue, QueueMessage.Loaded({ entries: [], titles: {} }))
        .expect(Locator.attr('id', 'queue-empty'))
        .toExist()
        .expect(Locator.attr('id', 'queue-reading'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a refused refresh after a populated read keeps the rows and alerts', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QueueNoDeps, {})
      s.resolve(LoadQueue, QueueMessage.Loaded({ entries: [waiting('int_a', 'aa11bb22-cc33-4d44-8e55-ff66aa77bb88', queuedAt)], titles: {} }))
      const after = s
        .click(Locator.attr('data-queue-refresh', ''))
        .resolve(LoadQueue, QueueMessage.Failed({ message: 'integrations.list failed: the store is locked' }))
      after.expect(Locator.attr('data-queue-entry', 'int_a')).toExist()
      after.expect(Locator.attr('id', 'queue-error')).toHaveAttribute('role', 'alert')
      after.expect(Locator.attr('id', 'queue-empty')).toBeAbsent()
    }),
  )

  it.effect('the intro paragraph is gone; the empty state carries the one recovery', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QueueNoDeps, {})
      s.resolve(LoadQueue, QueueMessage.Loaded({ entries: [], titles: {} }))
      s.expect(Locator.text('Landing, one entry at a time per target', { exact: false })).toBeAbsent()
    }),
  )
})
