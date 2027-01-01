// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { PreviewCard, PreviewCardEvents } from '@effect/ui-kit'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { css } from '@notrecode/design/css'
import { decodeSlotConditions } from '@notrecode/runtime-contracts/ui-contribution'
import { slotWhenHolds } from '@notrecode/runtime-contracts/slot-when'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { RunSummary } from '../src/index.ts'
import { runChip, runsPanel } from '../src/ui-metadata.ts'
import RunChipIsland, { Message, ReadParams, Resolve, RunChipNoDeps } from '../src/ui/run-chip.ts'
import { LoadRuns, RunsMessage, RunsNoDeps, runsUrl } from '../src/ui/runs.ts'

/**
 * Owner, 2026-12-15: run ids an answer names were plain code, and a run id is a bare UUID like a thread's. The timeline
 * offers a UUID no thread answered to `markdown.inline:code`; the run chip there reads `runs.get` and links to the run
 * in the Runs panel, or stays code when no run answers (DSH's resolve-then-draw code references).
 */
const red = css.class({ color: 'danger-ink' })
const isRed = new RegExp(`(^| )${red}( |$)`, 'u')
const isNotRed = new RegExp(`^(?!.*(^| )${red}( |$))`, 'u')

describe('a run id in inline code', () => {
  it('is offered to the chip only when it is a bare UUID', () => {
    assert.strictEqual(runChip.slot, 'markdown.inline:code')
    assert.strictEqual(runChip.source.module, '@notrecode/runs/ui/run-chip')
    assert.strictEqual(RunChipIsland.events, IslandEvents)
    assert.deepStrictEqual(runsPanel.params, ['runId'])
    const draws = (value: string) => slotWhenHolds({ when: decodeSlotConditions(runChip.when), params: { value } })
    assert.isTrue(draws('0b6c6f9e-1111-4222-8333-444455556666'))
    for (const value of ['thread-0b6c6f9e-1111-4222-8333-444455556666', 'run_aaaaaaaa', 'a8c03454', 'runs.list']) assert.isFalse(draws(value), value)
  })

  const id = '0b6c6f9e-1111-4222-8333-444455556666'
  type Found = Parameters<typeof Message.Resolved>[0]['found']
  const found = (over: Partial<Found> = {}): Found => ({
    kind: 'agent.turn',
    state: 'completed',
    threadId: 't-other',
    reason: null,
    updatedAt: 1_700_000_000_000,
    title: 'Fix the login flow',
    readAt: 1_700_000_120_000,
    ...over,
  })
  const hover = PreviewCardEvents.RequestedOpen({ triggerId: null, reason: 'trigger-hover' })

  // Owner, 2026-12-15: the face is the state's mark and what the run is (Linear's mention, GitHub's check), never the raw
  // id; the id, kind, state, age and failure live in the hover card, which reads the run again as it opens.
  it.effect("draws the state's mark and the thread the run drove, and keeps the id, kind, state and age in its card", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunChipNoDeps, {})
      s.resolve(ReadParams, Message.Params({ runId: id, reading: 't-here' }))
      s.expectExact(Resolve.make({ runId: id, reading: 't-here' }))
      s.expect(Locator.tag('code')).toHaveText(id)
      s.resolve(Resolve, Message.Resolved({ found: found({ state: 'running' }) }))
      s.expect(Locator.attr('data-run-chip', id)).toHaveText('●Fix the login flow')
      s.expect(Locator.attr('data-run-chip', id)).toHaveAttribute('data-run-state', 'running')
      s.childEmit(PreviewCard, 'run-card', hover)
      s.expectExact(Resolve.make({ runId: id, reading: 't-here' }))
      s.resolve(Resolve, Message.Resolved({ found: found({ state: 'failed', reason: 'Tests failed\nat line 3' }) }))
      s.expect(Locator.attr('data-run-chip', id)).toHaveText('✕Fix the login flow')
      s.expect(Locator.attr('data-run-card', id)).toHaveText(new RegExp(`${id}agent\\.turn · Failed · 2m ago`, 'u'))
      s.expect(Locator.attr('data-run-card-reason')).toHaveText('Tests failed')
      s.expect(Locator.attr('data-run-card-reason')).toHaveAttribute('class', isRed)
      s.click(Locator.attr('data-run-chip', id)).emitted(IslandEvents.OpenPanel({ kind: 'runs', params: { runId: id } }))
    }),
  )

  it.effect('says a run that waits for a slot is in line, the word its thread and the status bar use', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunChipNoDeps, {})
      s.resolve(ReadParams, Message.Params({ runId: id, reading: 't-here' }))
      s.resolve(Resolve, Message.Resolved({ found: found({ state: 'queued' }) }))
      s.expect(Locator.attr('data-run-chip', id)).toHaveAttribute('aria-label', 'Fix the login flow, In line run: open in Runs')
      s.childEmit(PreviewCard, 'run-card', hover)
      s.resolve(Resolve, Message.Resolved({ found: found({ state: 'queued', reason: 'Waiting to start: 5 ahead, 1 of 1 slot taken' }) }))
      s.expect(Locator.attr('data-run-card-reason')).toHaveText('Waiting to start: 5 ahead, 1 of 1 slot taken')
      s.expect(Locator.attr('data-run-card-reason')).toHaveAttribute('class', isNotRed)
    }),
  )

  it.effect('names a run of the thread being read by its kind, and one with no name by its short id', () =>
    Effect.gen(function* () {
      const own = yield* HtmlScene.make(RunChipNoDeps, {})
      own.resolve(ReadParams, Message.Params({ runId: id, reading: 't-here' }))
      own.resolve(Resolve, Message.Resolved({ found: found({ threadId: 't-here', title: '' }) }))
      own.expect(Locator.attr('data-run-chip', id)).toHaveText('✓agent.turn')
      const untitled = yield* HtmlScene.make(RunChipNoDeps, {})
      untitled.resolve(ReadParams, Message.Params({ runId: id, reading: 't-here' }))
      untitled.resolve(Resolve, Message.Resolved({ found: found({ title: '' }) }))
      untitled.expect(Locator.attr('data-run-chip', id)).toHaveText('✓0b6c6f9e')
    }),
  )

  it.effect('stays code when no run answers', () =>
    Effect.gen(function* () {
      const gone = yield* HtmlScene.make(RunChipNoDeps, {})
      gone.resolve(ReadParams, Message.Params({ runId: id, reading: 't-here' }))
      gone.expectExact(Resolve.make({ runId: id, reading: 't-here' }))
      gone.resolve(Resolve, Message.Missing())
      gone.expect(Locator.attr('data-run-chip')).toBeAbsent()
      gone.expect(Locator.tag('code')).toHaveText(id)
    }),
  )
})

describe('the Runs panel opened on one run', () => {
  const row = (runId: string): RunSummary => ({
    runId,
    kind: 'agent',
    threadId: null,
    state: 'completed',
    reason: null,
    pendingApproval: null,
    pendingWait: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_002_400,
  })

  it.effect('filters to it while the address bar names no filter', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunsNoDeps, {})
      s.resolve(LoadRuns, RunsMessage.Loaded({ rows: [row('run-aaaa'), row('run-bbbb')], titles: [], now: 1_700_000_062_400, focus: 'run-bbbb' }))
      s.resolve(runsUrl.reading, runsUrl.defaults)
      s.expect(Locator.attr('data-run')).toHaveCount(1)
      s.expect(Locator.attr('data-run', 'run-bbbb')).toExist()
    }),
  )

  it.effect('draws a failure in red and a place in line as quiet text', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunsNoDeps, {})
      const rows = [
        { ...row('run-aaaa'), state: 'failed' as const, reason: 'Tests failed' },
        { ...row('run-bbbb'), state: 'queued' as const, reason: 'Waiting to start: 5 ahead, 1 of 1 slot taken' },
      ]
      s.resolve(LoadRuns, RunsMessage.Loaded({ rows, titles: [], now: 1_700_000_062_400, focus: '' }))
      s.resolve(runsUrl.reading, runsUrl.defaults)
      s.expect(Locator.attr('data-run-reason', 'run-aaaa')).toHaveAttribute('class', isRed)
      s.expect(Locator.attr('data-run-reason', 'run-bbbb')).toHaveAttribute('class', isNotRed)
    }),
  )

  it.effect('says a queued run is in line, and that word finds it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunsNoDeps, {})
      const rows = [row('run-aaaa'), { ...row('run-bbbb'), state: 'queued' as const }]
      s.resolve(LoadRuns, RunsMessage.Loaded({ rows, titles: [], now: 1_700_000_062_400, focus: 'in line' }))
      s.resolve(runsUrl.reading, runsUrl.defaults)
      s.expect(Locator.attr('data-run')).toHaveCount(1)
      s.expect(Locator.attr('data-run', 'run-bbbb')).toHaveText(/In line/u)
    }),
  )
})
