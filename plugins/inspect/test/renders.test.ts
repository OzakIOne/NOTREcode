import { assert, describe, it } from '@effect/vitest'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { inspectExposures } from '../src/exposures.ts'

/**
 * What `notre ui regions` prints: one line per region with its name, the plugins that fill it and how many items it
 * holds. Owner review (plans/work/plugin-source.md, work line pse3dsc4): a region holding one item said `1 items`.
 */

const regionsTool = inspectExposures.flatMap(entry => (entry._tag === 'Tool' && entry.operation === 'ui.regions' ? [entry] : []))[0]

/** One region holding `count` items, as `ui.regions` answers it. */
const region = (count: number) => ({
  regions: [
    {
      regionId: 'thread.composer.dock',
      plugins: ['goals'],
      items: Array.from({ length: count }, (_, index) => `item-${index}`),
    },
  ],
})

describe('the CLI render of ui.regions', () => {
  it('counts its items in the words that fit the count: one item, two items, no items', () => {
    const spec = regionsTool?.render
    if (spec === undefined) return assert.fail('ui.regions declares a render spec the CLI prints')
    const printed = (count: number) => (renderOutput({ spec, output: region(count) })?.lines ?? []).map(line => line.text)

    assert.deepStrictEqual(printed(1), ['thread.composer.dock\tgoals\t1 item'])
    assert.deepStrictEqual(printed(2), ['thread.composer.dock\tgoals\t2 items'])
    assert.deepStrictEqual(printed(0), ['thread.composer.dock\tgoals\t0 items'])
  })
})
