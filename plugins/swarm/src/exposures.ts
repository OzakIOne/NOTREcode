import { exposeTools, type ToolExposure } from '@maocode/mcp/contracts'
import { SwarmLand, SwarmStart, SwarmStatusQuery, swarmPlan } from './contracts.ts'

const taskLine = '  {key}  {own|count} files[[  deps {dependsOn|join:,}]]'

/**
 * Every swarm operation on every channel from one declaration: agent tool, MCP tool, the generated `mao swarm …`
 * command with flags from the Schema, and a web palette action. A plan is read as layers, claims and an estimate, so the
 * text renders exactly that before anyone spends a token; a start names the run and each task's workspace; a status
 * names what each task changed and whether the shared prefix was served from cache.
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
  {
    _tag: 'Tool',
    operation: SwarmStart.id,
    title: 'Start a swarm packet',
    cli: { path: ['swarm', 'start'] },
    render: {
      _tag: 'Text',
      lines: ['swarm {runId}  {tasks|count} tasks  digest {digest|head:12}', { each: 'tasks', lines: ['  {key}  {workspace}  run {runId}'] }, '{note}'],
    },
  },
  {
    _tag: 'Tool',
    operation: SwarmLand.id,
    title: 'Accept, join and land a swarm',
    cli: { path: ['swarm', 'land'] },
    render: {
      _tag: 'Text',
      lines: [
        'swarm {runId}  {stage}',
        { each: 'layers', lines: ['  layer {index}  accepted {accepted}  {bookmark}[[  {topCommit|head:12}]]'] },
        { each: 'started', lines: ['  started {key}  {workspace}'] },
        'landing {landing.state}[[  {landing.landedCommit|head:12}]][[  review {review.id}]]',
        '{note}',
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: SwarmStatusQuery.id,
    title: 'Read a swarm’s tasks',
    cli: { path: ['swarm', 'status'] },
    render: {
      _tag: 'Text',
      lines: [
        'swarm {runId}  {state}  {tasks|count} tasks  peak {concurrency.peak} at once',
        { each: 'tasks', lines: ['  {key}  {state}  {changedPaths|count} changed[[  {escaped|count} escaped]]'] },
        'prefix shared {prefixProof.shared}  second call cached {prefixProof.secondCall.cachedTokens}/{prefixProof.atLeast}',
      ],
    },
  },
]

export const exposures = exposeTools({ name: 'swarm', entries: [...entries] })
