import { assert, describe, it } from '@effect/vitest'
import { KeptSegments } from '../src/ui/kept-segments.ts'
import { reloadReadingTtlMs } from '../src/ui/reload-scroll.ts'

/**
 * The reading a reload's first frame reserves a late seat with (the header's launcher strip): it belongs to one thread, in
 * one window width, for as long as a reading does — and a seat no box draws keeps nothing.
 */
describe('the widths a thread panel keeps for its next load', () => {
  const saved = { threadId: 'a', width: 1280, segments: { launchers: 126, composer: 214 }, savedAt: 100 }
  it('keeps them for the thread they were drawn in, in this window, for the reading’s life', () => {
    const kept = KeptSegments.retained(saved, 'a', 1280, 101)
    assert.deepEqual(kept, { launchers: 126, composer: 214 }, `kept ${JSON.stringify(kept)}`)
    assert.isNull(KeptSegments.retained(saved, 'b', 1280, 101), 'another thread draws other seats')
    assert.isNull(KeptSegments.retained(saved, 'a', 390, 101), 'a phone reserves what a phone drew')
    assert.isNull(KeptSegments.retained(saved, '', 1280, 101), 'a panel with no thread keeps nothing')
    assert.isNull(KeptSegments.retained(saved, 'a', 1280, 99), 'a save from the future is not believed')
    assert.isNull(KeptSegments.retained(saved, 'a', 1280, 100 + reloadReadingTtlMs), 'and one from another reading has aged out')
  })
  it('keeps no seat that draws nothing, and rounds the width it keeps', () => {
    const shrunk = KeptSegments.retained({ ...saved, segments: { launchers: 0, composer: -4, meter: 126.44 } }, 'a', 1280, 101)
    assert.deepEqual(shrunk, { meter: 126.4 }, `kept ${JSON.stringify(shrunk)}`)
    for (const width of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const odd = KeptSegments.retained({ ...saved, segments: { ...saved.segments, composer: width } }, 'a', 1280, 101)
      assert.deepEqual(odd, { launchers: 126 }, `kept ${JSON.stringify(odd)} from a composer of ${String(width)}`)
    }
    assert.isNull(KeptSegments.retained({ ...saved, segments: {} }, 'a', 1280, 101), 'nothing drawn, nothing reserved')
  })
})
