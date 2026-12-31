/**
 * Night-review N4: user-facing queries shipped with no exposure entry, so they reached no channel at all, and the
 * watchtower README documented `notre op run watchtower.runs` as the workaround. One exposure entry is what a generated
 * `notre` command, an MCP tool, an agent tool and a palette action all come from (golden rule 3), so this test reads the
 * exposure lists the way `tools.list` does and names each operation with its channel; federation's own are in its tests.
 */
import { assert, describe, it } from '@effect/vitest'
import { entries as runsRows } from '@notrecode/runs/exposures'
import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { entries as watchtowerRows } from '@notrecode/watchtower/exposures'
import { kebab } from '@notrecode/runtime-contracts/kebab'

const merged: ReadonlyArray<Exposure> = [...watchtowerRows, ...runsRows]

/** Every entry naming one operation: a plugin may add a `render` to a row another plugin classified. */
const entriesOf = (operation: string) => merged.filter(each => each._tag !== 'Resource' && each.operation === operation)

const toolOf = (operation: string) => entriesOf(operation).flatMap(each => (each._tag === 'Tool' ? [each] : []))

/** The command an entry spells, the way the CLI generator reads it: its `cli.path`, else the id's own words. */
const commandOf = (operation: string) => {
  const [entry] = toolOf(operation)
  assert.isDefined(entry)
  return `notre ${(entry.cli?.path ?? operation.split('.').map(kebab)).join(' ')}`
}

describe('the night-review operations reach a channel', () => {
  it('classifies both as tools', () => {
    const channels = Object.fromEntries(merged.flatMap(each => (each._tag === 'Resource' ? [] : [[each.operation, each._tag] as const])))
    assert.deepStrictEqual(
      {
        'runs.simulate': channels['runs.simulate'],
        'watchtower.runs': channels['watchtower.runs'],
      },
      {
        'runs.simulate': 'Tool',
        'watchtower.runs': 'Tool',
      },
    )
  })

  it('spells each tool command, with the arguments and the render its siblings have', () => {
    assert.strictEqual(commandOf('runs.simulate'), 'notre runs simulate')
    assert.deepStrictEqual(toolOf('runs.simulate')[0]?.cli?.positional, ['workflow', 'seed'])

    assert.strictEqual(commandOf('watchtower.runs'), 'notre watchtower runs')
    const runs = toolOf('watchtower.runs')[0]
    assert.strictEqual(runs?.render?._tag, 'Table')
    assert.deepStrictEqual(runs?.render?._tag === 'Table' ? runs.render.columns.map(column => column.label) : undefined, [
      'STARTED',
      'FINISHED',
      'SOURCES',
      'NEW',
      'ERROR',
    ])
  })
})
