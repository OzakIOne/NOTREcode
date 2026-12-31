import { assert, describe, it } from '@effect/vitest'
import { ToolExposure } from '@notrecode/runtime-contracts/exposure'
import type { RenderSpec } from '@notrecode/runtime-contracts/exposure-presentation'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { Schema } from 'effect'
import { catalogEntries } from '../src/exposures.ts'

const agentLine = (spec: RenderSpec, maxSteps: number | null) =>
  (
    renderOutput({
      spec,
      output: {
        id: 'default',
        description: 'The default coding agent.',
        isDefault: true,
        model: null,
        approvalMode: 'inherit',
        maxSteps,
        systemPrompt: 'You are a coding agent.',
        tools: [],
      },
    })?.lines ?? []
  )
    .map(line => line.text)
    .join('\n')

describe('the agent-loop exposures', () => {
  it('shows an unset maxSteps as no cap instead of hiding it', () => {
    const entry = catalogEntries.find(each => each._tag === 'Tool' && each.operation === 'agents.get')
    if (entry?._tag !== 'Tool' || entry.render === undefined) return assert.fail('agents.get has a render spec')
    assert.include(agentLine(entry.render, null), 'maxSteps no cap')
    assert.include(agentLine(entry.render, 30), 'maxSteps 30')
  })

  it('every row decodes, and an operation is never both a tool and internal', () => {
    for (const entry of catalogEntries) if (entry._tag === 'Tool') Schema.decodeUnknownSync(ToolExposure)(entry)
    const tools = new Set(catalogEntries.flatMap(entry => (entry._tag === 'Tool' ? [entry.operation] : [])))
    const internal = catalogEntries.flatMap(entry => (entry._tag === 'Internal' ? [entry.operation] : []))
    assert.deepStrictEqual(
      internal.filter(id => tools.has(id)),
      [],
    )
  })
})
