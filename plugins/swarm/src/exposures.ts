import { exposeTools, type ToolExposure } from '@maocode/mcp/contracts'
import { swarmPlan } from './contracts.ts'

const taskLine = '  {key}  {own|count} files[[  deps {dependsOn|join:,}]]'

/**
 * The one operation on every channel from one declaration: agent tool, MCP tool, the generated `mao swarm plan`
 * command with flags from the Schema, and a web palette action. A plan is read as layers, claims and an estimate, so the
 * text renders exactly that before anyone spends a token.
 */
const entries: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: swarmPlan.id,
    title: 'Plan a swarm packet',
    cli: { path: ['swarm', 'plan'] },
    render: {
      _tag: 'Text',
      lines: [
        'swarm {digest|head:12}  {tasks|count} tasks  {layers|count|map:1=layer,*=layers}',
        'landing {landing}  base {base|head:12}[[  item {item.id}]]',
        { each: 'layers', lines: ['  layer {@index}:', { each: '', lines: ['    {.}'] }] },
        'start {startOrder|join: → }',
        { each: 'tasks', lines: [taskLine] },
        'prefix {estimate.prefixTokens} tokens  first call {estimate.firstCallInputTokens}  total {estimate.totalInputTokens}',
      ],
    },
  },
]

export const exposures = exposeTools({ name: 'swarm', entries: [...entries] })
