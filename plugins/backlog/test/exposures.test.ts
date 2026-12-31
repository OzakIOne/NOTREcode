import { assert, describe, it } from '@effect/vitest'
import { ToolExposure } from '@notrecode/runtime-contracts/exposure'
import type { RenderSpec } from '@notrecode/runtime-contracts/exposure-presentation'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { Schema } from 'effect'
import { entries } from '../src/exposures.ts'

const text = (spec: RenderSpec, output: Schema.Json) => (renderOutput({ spec, output })?.lines ?? []).map(line => `${line.status ? '! ' : ''}${line.text}`)

describe('the backlog exposures', () => {
  it('create and start read as one item line and the next step, not the whole item as JSON (dogfooding)', () => {
    const specOf = (operation: string) => {
      const entry = entries.find(each => each._tag === 'Tool' && each.operation === operation)
      return entry?._tag === 'Tool' ? entry.render : undefined
    }
    const created = specOf('backlog.create')
    const started = specOf('backlog.start')
    if (created === undefined || started === undefined) return assert.fail('backlog.create and backlog.start declare a render spec')
    const item = { id: 'k3f9', title: 'Record T6', status: 'inbox', priority: 'medium', claim: null }
    assert.deepStrictEqual(text(created, item), ['b:k3f9\tinbox\tmedium\t-\tRecord T6'])
    assert.deepStrictEqual(text(started, { item: { ...item, status: 'doing' }, runId: 'r1', threadId: 't1', workspace: null, reviewMode: 'human' }), [
      'b:k3f9 doing: run r1 on thread t1',
      '! next: `notre runs show r1` (a parked run: `notre runs approve r1`), then `notre review list` (review gate: human)',
    ])
  })

  it('every row decodes, and an operation is never both a tool and internal', () => {
    for (const entry of entries) if (entry._tag === 'Tool') Schema.decodeUnknownSync(ToolExposure)(entry)
    const tools = new Set(entries.flatMap(entry => (entry._tag === 'Tool' ? [entry.operation] : [])))
    const internal = entries.flatMap(entry => (entry._tag === 'Internal' ? [entry.operation] : []))
    assert.deepStrictEqual(
      internal.filter(id => tools.has(id)),
      [],
    )
  })
})
