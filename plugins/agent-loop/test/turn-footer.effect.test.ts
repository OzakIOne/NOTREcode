import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import type { TurnSummary } from '../src/turn-summary-contracts.ts'
import { turnFooter } from '../src/ui-metadata.ts'
import turnFooterIsland, { ReadSummary, TurnFooter, TurnFooterMessage, TurnFooterNoDeps } from '../src/ui/turn-footer.ts'

/** The line under each finished agent turn (`timeline.turn.footer`), from `turns.summary`. */

const turn = (over: Partial<TurnSummary> = {}): TurnSummary => ({
  runId: 'r-1',
  threadId: 't-1',
  state: 'completed',
  startedAt: 1_796_490_000_000,
  durationMs: 4_000,
  line: 'ran 1 command · edited 1 file · 4s',
  source: 'counts',
  counts: { commands: 1, failedCommands: 0, edited: ['src/a.ts'], read: [], searches: 0, otherCalls: 0, failedCalls: 0 },
  ...over,
})

const footerOf = (value: TurnSummary | null) =>
  Effect.map(HtmlScene.make(TurnFooterNoDeps, {}), s => s.expectHas(ReadSummary.make()).resolve(ReadSummary, TurnFooterMessage.Loaded({ turn: value })))

describe('the turn footer', () => {
  it.effect('is declared as an island in the turn footer slot', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(turnFooter.source, { _tag: 'Island', module: '@notrecode/agent-loop/ui/turn-footer' })
      assert.strictEqual(turnFooterIsland.component, TurnFooter)
      assert.strictEqual(turnFooterIsland.events, IslandEvents)
    }),
  )

  it.effect('draws the line turns.summary folds, with the files it touched as its tip', () =>
    Effect.gen(function* () {
      const s = yield* footerOf(turn())
      s.expect(Locator.attr('data-turn-summary', 'counts')).toHaveText('ran 1 command · edited 1 file · 4s')
      s.expect(Locator.attr('data-turn-summary', 'counts')).toHaveAttribute('data-tip', 'edited src/a.ts')
    }),
  )

  it.effect('a counted line of other tool calls only, or a turn with no tool, stays quiet (dogfood 2026-12-04 #7)', () =>
    Effect.gen(function* () {
      const others = yield* footerOf(
        turn({ line: '1 other tool call · 20s', counts: { commands: 0, failedCommands: 0, edited: [], read: [], searches: 0, otherCalls: 1, failedCalls: 0 } }),
      )
      others.expect(Locator.attr('data-turn-summary', 'quiet')).toHaveText('')
      const modelLine = yield* footerOf(
        turn({
          line: 'checked the CI logs · 20s',
          source: 'model',
          counts: { commands: 0, failedCommands: 0, edited: [], read: [], searches: 0, otherCalls: 1, failedCalls: 0 },
        }),
      )
      modelLine.expect(Locator.attr('data-turn-summary', 'model')).toHaveText('checked the CI logs · 20s')
    }),
  )

  it.effect('a failed read draws nothing but says it failed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnFooterNoDeps, {})
      s.expect(Locator.attr('data-turn-summary', 'empty'))
        .toExist()
        .resolve(ReadSummary, TurnFooterMessage.Failed({ error: 'TurnsUnavailable' }))
        .expect(Locator.attr('data-turn-summary', 'failed'))
        .toExist()
    }),
  )

  it.effect('two footers keep their own turn: a second turn never redraws the first', () =>
    Effect.gen(function* () {
      const first = yield* footerOf(turn())
      const second = yield* footerOf(
        turn({
          runId: 'r-2',
          line: 'read 3 files · 9s',
          counts: { commands: 0, failedCommands: 0, edited: [], read: ['a', 'b', 'c'], searches: 0, otherCalls: 0, failedCalls: 0 },
        }),
      )
      first.expect(Locator.attr('data-turn-summary', 'counts')).toHaveText('ran 1 command · edited 1 file · 4s')
      second.expect(Locator.attr('data-turn-summary', 'counts')).toHaveText('read 3 files · 9s')
    }),
  )
})
