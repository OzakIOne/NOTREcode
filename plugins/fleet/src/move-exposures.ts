import type { Exposure } from '@maocode/mcp/contracts'
import { fleetDrainCancel, fleetDrainMove, fleetDrainPlan, fleetDrainRetry, fleetDrainStatus, fleetUncordon } from './contracts.ts'

/**
 * The drain, on every channel: the same schemas an agent tool, an MCP tool, a generated `mao` command and a web palette
 * action bind to. Rendering is data, so each surface shows the same stage and the same next action.
 *
 * None of these expose a raw worker API: a drain is decided by the owner, and its internal transfer stays off the wire.
 */
export const moveExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: fleetDrainPlan.id,
    title: 'Preview a worker drain',
    render: {
      _tag: 'Text',
      lines: [
        'drain {workerId}',
        { when: 'to', lines: ['  to {to}'] },
        { status: 'target: {targetReason}' },
        { status: '{outstanding} request(s) running; cordoned: {cordoned|yes:yes|no:no}' },
        { each: 'movable', lines: ['movable  {workspace} at {epoch}'], empty: 'no workspace named: this drain only finishes and holds the worker' },
        { each: 'blocked', lines: ['blocked  {workspace}: {reason}'] },
        { when: 'estimatedTransferBytes', lines: ['about {estimatedTransferBytes|fixed:0} bytes to carry'] },
        { status: '{next}' },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: fleetDrainMove.id,
    title: 'Drain or move a worker (durable)',
    render: {
      _tag: 'Text',
      lines: [
        '{drainId}  {phase}',
        { each: 'items', lines: ['  {workspace}: {stage}{toEpoch| → :}{toEpoch}{reason| — :}{reason}'] },
        { status: '{safeToStop|yes:safe to stop this machine|no:not safe to stop yet}' },
        { status: '{reason}' },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: fleetDrainStatus.id,
    title: 'Drain status',
    render: {
      _tag: 'Table',
      rows: 'moves',
      columns: [
        { label: 'drain', value: '{drainId}' },
        { label: 'from', value: '{source}' },
        { label: 'to', value: '{target|default:-}' },
        { label: 'phase', value: '{phase}' },
        { label: 'workspaces', value: '{items|count}' },
        { label: 'safe to stop', value: '{safeToStop|yes:yes|no:not yet}' },
      ],
      empty: 'no drain recorded here; `mao fleet drain <worker>` previews one',
    },
  },
  {
    _tag: 'Tool',
    operation: fleetDrainCancel.id,
    title: 'Cancel a drain',
    render: { _tag: 'Text', lines: ['{drainId}  {phase}', { status: '{reason}' }] },
  },
  {
    _tag: 'Tool',
    operation: fleetDrainRetry.id,
    title: 'Retry a blocked workspace',
    render: {
      _tag: 'Text',
      lines: ['{drainId}  {phase}', { each: 'items', lines: ['  {workspace}: {stage}{reason| — :}{reason}'] }, { status: '{reason}' }],
    },
  },
  {
    _tag: 'Tool',
    operation: fleetUncordon.id,
    title: 'Uncordon a drained worker',
    render: { _tag: 'Text', lines: ['{workerId}: {cordoned|yes:cordoned|no:takes new work again}'] },
  },
]
