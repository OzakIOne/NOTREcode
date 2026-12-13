import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { ToolTiming } from '../src/turn-summary-contracts.ts'
import { toolTimingMeta } from '../src/ui-metadata.ts'
import toolMetaIsland, { ReadTiming, ToolMeta, ToolMetaMessage, ToolMetaNoDeps } from '../src/ui/tool-meta.ts'

/** How long each tool call took, beside its row (`timeline.tool.meta`), from the shared `turns.timing` read. */

const startedAt = Date.UTC(2026, 10, 29, 13, 2, 11)

const timing = (over: Partial<ToolTiming> = {}): ToolTiming => ({
  callId: 'c-1',
  runId: 'r-1',
  tool: 'shell_run',
  step: 1,
  startedAt,
  endedAt: startedAt + 1_200,
  durationMs: 1_200,
  isError: false,
  ...over,
})

const running = timing({ endedAt: null, durationMs: null })

describe('the tool timing meta', () => {
  it.effect('is declared as an island beside each tool row', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(toolTimingMeta.source, { _tag: 'Island', module: '@notrecode/agent-loop/ui/tool-meta' })
      assert.strictEqual(toolMetaIsland.component, ToolMeta)
      assert.strictEqual(toolMetaIsland.events, IslandEvents)
    }),
  )

  it.effect('a finished call shows how long it took, its start as the tip, and reads no more', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ToolMetaNoDeps, {})
      s.expectHas(ReadTiming.make({ delayMs: 0, newerThan: 0 }))
        .resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: timing(), readAt: 10, settled: true }))
        .expect(Locator.attr('data-tool-timing', 'done'))
        .toHaveText('1.2s')
        .expect(Locator.attr('data-tool-timing', 'done'))
        .toHaveAttribute('data-tip', new Date(startedAt).toISOString())
      assert.deepStrictEqual(s.pending, [])
    }),
  )

  it.effect('a running call says so and reads again in 2 s, never taking the read it already saw', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ToolMetaNoDeps, {})
      s.resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: running, readAt: 10, settled: false }))
        .expect(Locator.attr('data-tool-timing', 'running'))
        .toHaveText('running')
        .expectHas(ReadTiming.make({ delayMs: 2_000, newerThan: 10 }))
        .resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: timing(), readAt: 12, settled: true }))
        .expect(Locator.attr('data-tool-timing', 'done'))
        .toHaveText('1.2s')
      assert.deepStrictEqual(s.pending, [])
    }),
  )

  it.effect('a row the timeline says ended never shows the running read cached before it ended: it reads again at once', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ToolMetaNoDeps, {})
      s.resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: running, readAt: 10, settled: true }))
        .expect(Locator.attr('data-tool-timing', 'empty'))
        .toExist()
        .expectHas(ReadTiming.make({ delayMs: 0, newerThan: 10 }))
        .resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: timing(), readAt: 11, settled: true }))
        .expect(Locator.attr('data-tool-timing', 'done'))
        .toHaveText('1.2s')
    }),
  )

  it.effect('two rows keep their own call: one ending never changes the other', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ToolMetaNoDeps, {})
      const second = yield* HtmlScene.make(ToolMetaNoDeps, {})
      first.resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: running, readAt: 10, settled: false }))
      second.resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: timing({ callId: 'c-2', durationMs: 65_000 }), readAt: 10, settled: true }))
      first.expect(Locator.attr('data-tool-timing', 'running')).toHaveText('running')
      second.expect(Locator.attr('data-tool-timing', 'done')).toHaveText('1m 05s')
      first.resolve(ReadTiming, ToolMetaMessage.Loaded({ timing: timing(), readAt: 12, settled: true }))
      first.expect(Locator.attr('data-tool-timing', 'done')).toHaveText('1.2s')
      second.expect(Locator.attr('data-tool-timing', 'done')).toHaveText('1m 05s')
    }),
  )
})
