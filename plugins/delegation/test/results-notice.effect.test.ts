import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import type { DelegationResults } from '../src/contracts.ts'
import { resultsNoticeItem } from '../src/ui-metadata.ts'
import resultsNoticeIsland, { ReadResults, ResultsNotice, ResultsNoticeMessage, ResultsNoticeNoDeps } from '../src/ui/results-notice.ts'

/**
 * The moment the subagents reported back, the delegation plugin's `timeline.part` item: one quiet line, since each
 * child's state and outcome live in the delegating turn's subagent list; a resumed child keeps its own line.
 */

const at = new Date(2026, 11, 3, 22, 4).getTime()
const clock = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

const results = (children: DelegationResults['children'], resumed: DelegationResults['resumed'] = []): DelegationResults => ({ children, resumed })
const parser = { threadId: 'child-1', runId: 'run-1', title: 'Parser', state: 'completed', text: '## SHOWCASE\n1. Parser done' }

const loaded = (value: DelegationResults) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ResultsNoticeNoDeps, {})
    s.expectHas(ReadResults.make()).resolve(ReadResults, ResultsNoticeMessage.Loaded({ results: value, at, now: at }))
    return s
  })

describe('the notice of a subagent report', () => {
  it.effect('its slot item draws the delegation.results part, and the module is the provided component', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(resultsNoticeItem, {
        _tag: 'SlotItem',
        plugin: 'delegation',
        slot: 'timeline.part:delegation.results',
        id: 'delegation.results',
        title: 'Subagent results',
        source: { _tag: 'Island', module: '@maocode/delegation/ui/results-notice' },
      })
      assert.strictEqual(resultsNoticeIsland.component, ResultsNotice)
      assert.strictEqual(resultsNoticeIsland.events, IslandEvents)
    }),
  )

  it.effect('one line for the report: how many reported back, how many failed, and when; no row per child', () =>
    Effect.gen(function* () {
      const s = yield* loaded(results([parser]))
      s.expect(Locator.attr('data-part', 'subagent-reported')).toHaveText(`1 subagent reported back${clock}`)
      s.expect(Locator.attr('data-part', 'subagent-result')).toBeAbsent()
    }),
  )

  it.effect("a report of a turn's subagents is a quiet link to that turn's list, which already counts them", () =>
    Effect.gen(function* () {
      const s = yield* loaded({ ...results([parser, { ...parser, runId: 'run-2', title: 'Lexer', state: 'failed', text: '' }]), turnRunId: 'turn-1' })
      const line = Locator.attr('data-part', 'subagent-reported')
      s.expect(line).toHaveText(`Subagents reported back${clock}`)
      s.expect(line).toHaveAttribute('data-turn-link', 'turn-1')
      s.click(line).emitted(IslandEvents.RunCommand({ command: 'timeline.turn.reveal', input: { runId: 'turn-1' } }))
    }),
  )

  it.effect('a failed or stopped child counts as failed; a resumed child keeps its line and Open thread', () =>
    Effect.gen(function* () {
      const s = yield* loaded(
        results(
          [
            parser,
            { ...parser, runId: 'run-2', title: 'Lexer', state: 'failed', text: '' },
            { ...parser, runId: 'run-3', title: 'Printer', state: 'cancelled' },
          ],
          [{ threadId: 'child-4', title: 'Docs' }],
        ),
      )
      s.expect(Locator.attr('data-part', 'subagent-reported')).toHaveText(`3 subagents reported back· 2 failed${clock}`)
      s.expect(Locator.attr('data-part', 'subagent-resumed')).toHaveText('Subagent handed its task back, resumedDocsOpen thread')
      s.click(Locator.attr('data-part', 'subagent-resumed-open')).emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: 'child-4' } }))
    }),
  )

  it.effect('a part it cannot read says where the results are instead', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ResultsNoticeNoDeps, {})
      s.expectHas(ReadResults.make()).resolve(ReadResults, ResultsNoticeMessage.Failed({ message: 'This report of the subagents could not be read.' }))
      s.expect(Locator.attr('role', 'alert')).toHaveText('This report of the subagents could not be read.')
    }),
  )
})
