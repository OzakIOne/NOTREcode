// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { ReplayMarker } from '@notrecode/threads/contracts'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Effect } from 'effect'
import { ScrubberEvents } from '@notrecode/threads/web/scrub'
import { Scrubber, type ScrubberProps } from '@notrecode/threads/web/scrubber'

/** The one replay player (`scrubber.ts`), for a recording's waypoints and for a thread's markers. */

const marker = (id: string, index: number, fields: Partial<ReplayMarker> = {}): ReplayMarker => ({
  id,
  kind: 'turn',
  seq: index + 1,
  at: index,
  endAt: null,
  actor: '',
  actorKind: 'human',
  label: id,
  files: [],
  failed: false,
  callId: null,
  ...fields,
})

const base: ScrubberProps = {
  scope: '',
  markers: [marker('Typed', 0), marker('Submitted', 1), marker('end', 2)],
  at: 'Typed',
  playing: false,
  speed: 1,
  skipIdle: false,
  zoom: { from: 0, to: 1 },
  filter: { actor: '', file: '' },
  names: {},
  timeline: false,
  follow: null,
}

const control = (id: string) => Locator.attr('id', id)

describe('the replay scrubber', () => {
  it.effect('steps a recording one waypoint at a time, its slider text matching the readout', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Scrubber, base)
      s.expect(control('replay-seek')).toHaveAttribute('aria-valuetext', '1 of 3, Typed')
      s.expect(control('replay-seek')).toHaveAttribute('max', '2')
      s.expect(HtmlLocator.label('Waypoint')).toExist()
      s.expect(control('replay-position')).toHaveText('1/3 · Typed')
      s.expect(control('replay-step-back')).toHaveAttribute('disabled')
      s.expect(control('replay-zoom-in')).toBeAbsent()
      s.type(control('replay-seek'), '1').emitted(ScrubberEvents.Sought({ at: 'Submitted' }))
      s.click(control('replay-step-forward')).emitted(ScrubberEvents.Stepped({ by: 1 }))
      s.click(control('replay-play')).emitted(ScrubberEvents.Played({ playing: true }))
    }),
  )

  it.effect('at the end, Next and Play have nothing left to do', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Scrubber, { ...base, at: 'end' })
      s.expect(control('replay-position')).toHaveText('3/3 · end')
      s.expect(control('replay-step-forward')).toHaveAttribute('disabled')
      s.expect(control('replay-play')).toHaveAttribute('disabled')
    }),
  )

  it.effect('a thread replay draws its marks, skips idle, zooms, filters and goes back to live', () =>
    Effect.gen(function* () {
      const minute = 60_000
      const markers = [
        marker('ask', 0, { at: 0, actor: 'alice' }),
        marker('edit', 1, { at: minute, kind: 'edit', actor: 'claude', actorKind: 'agent', files: ['src/a.ts'], callId: 'c1', endAt: 2 * minute }),
        marker('later', 2, { at: 120 * minute, actor: 'alice' }),
      ]
      const s = yield* HtmlScene.make(Scrubber, { ...base, markers, at: 'edit', timeline: true, skipIdle: true })
      s.expect(Locator.attr('data-replay-kind', 'edit')).toExist()
      s.expect(Locator.attr('data-replay-band', String(118 * minute))).toExist()
      s.expect(Locator.attr('data-replay-marker', 'edit')).toExist()
      s.expect(control('replay-playhead')).toExist()
      s.click(control('replay-skip-idle')).emitted(ScrubberEvents.SkippedIdle({ on: false }))
      s.expect(control('replay-zoom-fit')).toHaveAttribute('disabled')
      s.click(control('replay-close')).emitted(ScrubberEvents.Closed())
    }),
  )

  it.effect('following a presenter says so, and offers Rejoin once this reader looked elsewhere', () =>
    Effect.gen(function* () {
      const following = yield* HtmlScene.make(Scrubber, { ...base, timeline: true, follow: { name: 'Bea', detached: false } })
      following.expect(control('replay-following')).toHaveText('Following Bea')
      const detached = yield* HtmlScene.make(Scrubber, { ...base, timeline: true, follow: { name: 'Bea', detached: true } })
      detached.click(control('replay-rejoin')).emitted(ScrubberEvents.Rejoined())
    }),
  )

  // Lead decision 2026-12-06: on a phone the scrubber's controls are one row; skip idle, zoom, speed, Who and File wait in
  // a sheet behind one button (YouTube's mobile player keeps speed and captions behind its settings sheet).
  it.effect('a thread replay keeps its filters, speed, zoom and skip idle in a sheet one button opens', () =>
    Effect.gen(function* () {
      const markers = [
        marker('ask', 0, { at: 0, actor: 'alice' }),
        marker('edit', 1, { at: 1, kind: 'edit', actor: 'claude', actorKind: 'agent', files: ['src/a.ts'] }),
      ]
      const s = yield* HtmlScene.make(Scrubber, { ...base, markers, at: 'edit', timeline: true })
      s.expect(control('replay-options')).toHaveAttribute('aria-expanded', 'false')
      s.expect(control('replay-options-sheet')).toBeAbsent()
      s.click(control('replay-options'))
      s.expect(control('replay-options')).toHaveAttribute('aria-expanded', 'true')
      s.expect(control('replay-options-sheet')).toExist()
      s.expect(control('replay-options-zoom-fit')).toExist()
      s.click(control('replay-options-skip-idle')).emitted(ScrubberEvents.SkippedIdle({ on: true }))
    }),
  )

  it.effect('a recording has no sheet: its one picker, speed, stays in the row', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Scrubber, base)
      s.expect(control('replay-options')).toBeAbsent()
    }),
  )

  // Owner 2026-12-06 ("the replay on phone UX really sucks"): YouTube's settings sheet and iOS Settings rows, not stacked
  // selects in a floating card. A switch for skip idle, segmented speed and zoom, Who and File as rows that push a picker.
  it.effect('the phone sheet is settings rows: a switch, two segmented controls, and Who and File rows that open a picker', () =>
    Effect.gen(function* () {
      const markers = [
        marker('ask', 0, { at: 0, actor: 'alice' }),
        marker('edit', 1, { at: 1, kind: 'edit', actor: 'claude', actorKind: 'agent', files: ['src/a.ts'] }),
      ]
      const s = yield* HtmlScene.make(Scrubber, { ...base, markers, at: 'edit', timeline: true, speed: 2 })
      s.click(control('replay-options'))
      s.expect(control('replay-options-skip-idle')).toHaveAttribute('role', 'switch')
      s.expect(control('replay-options-skip-idle')).toHaveAttribute('aria-checked', 'false')
      s.click(control('replay-options-skip-idle')).emitted(ScrubberEvents.SkippedIdle({ on: true }))
      s.expect(Locator.attr('data-replay-speed', '2')).toHaveAttribute('aria-pressed', 'true')
      s.click(Locator.attr('data-replay-speed', '4')).emitted(ScrubberEvents.Sped({ speed: 4 }))
      s.expect(control('replay-options-actor')).toHaveText('WhoEveryone')
      s.click(control('replay-options-actor'))
      s.expect(control('replay-options-picker')).toHaveAttribute('aria-label', 'Who')
      s.click(Locator.attr('data-replay-pick', 'claude')).emitted(ScrubberEvents.Filtered({ actor: 'claude', file: '' }))
      s.expect(control('replay-options-picker')).toBeAbsent()
      s.expect(control('replay-options-file')).toExist()
    }),
  )

  // Owner 2026-12-06: Who listed `run:3be8c51f-…` and `agent:default`. A person reads names: the agent's, the person's.
  it.effect('Who lists agents and people by name, never by participant or run id', () =>
    Effect.gen(function* () {
      const markers = [
        marker('ask', 0, { at: 0, actor: 'owner' }),
        marker('edit', 1, { at: 1, kind: 'edit', actor: 'agent:default', actorKind: 'agent', files: ['src/a.ts'] }),
        marker('approve', 2, { at: 2, kind: 'approval', actor: 'run:3be8c51f-9027-4e0f-b68e-1c4fbb12c5c4', actorKind: 'agent' }),
      ]
      const names = { owner: 'Ada Lovelace', 'agent:default': 'Builder' }
      const s = yield* HtmlScene.make(Scrubber, { ...base, markers, names, at: 'edit', timeline: true, filter: { actor: 'agent:default', file: '' } })
      s.click(control('replay-options'))
      s.expect(control('replay-options-actor')).toHaveText('WhoBuilder')
      s.click(control('replay-options-actor'))
      s.expect(Locator.attr('data-replay-pick', 'owner')).toHaveText('Ada Lovelace')
      s.expect(Locator.attr('data-replay-pick', 'agent:default')).toHaveText('Builder')
      s.expect(Locator.attr('data-replay-pick', 'run:3be8c51f-9027-4e0f-b68e-1c4fbb12c5c4')).toHaveText('Agent run')
      s.click(Locator.attr('data-replay-pick', 'owner')).emitted(ScrubberEvents.Filtered({ actor: 'owner', file: '' }))
    }),
  )

  it.effect('the transport is icons with the time and the step count beside them, and Live at the end', () =>
    Effect.gen(function* () {
      // A local 01:01: the reader's own clock form (12 or 24 hours) from the one function, which writes no leading zero.
      const minute = 60_000
      const edit = new Date(2026, 11, 9, 1, 1).getTime()
      const clock = TextKit.time({ at: edit })
      assert.notMatch(clock, /^0\d:/u, 'the hour has no leading zero')
      const markers = [marker('ask', 0, { at: edit - minute }), marker('edit', 1, { at: edit, kind: 'edit' }), marker('later', 2, { at: edit + minute })]
      const s = yield* HtmlScene.make(Scrubber, { ...base, markers, at: 'edit', timeline: true })
      s.expect(control('replay-time')).toHaveText(`${clock} · 2/3`)
      s.expect(control('replay-play')).toHaveAttribute('aria-label', 'Play')
      s.expect(control('replay-close')).toHaveAttribute('aria-label', 'Back to live')
    }),
  )
})
