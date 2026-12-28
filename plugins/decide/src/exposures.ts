import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { decisionCallersId } from '@notrecode/runtime-contracts/decision-advice'
import { decideAsk, decideStats } from './contracts.ts'

/**
 * `decide.ask` is a seam, not a command a person runs: a plan's `Judge` condition calls it, and a plugin replaces its
 * implementation. It is deliberately internal, so no agent gets a judge tool to call on its own behalf.
 */
export const decideExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Internal',
    operation: decideAsk.id,
    reason: 'a seam a plan step’s Judge condition calls; a plugin replaces its implementation instead of calling it by hand',
  },
  {
    _tag: 'Tool',
    operation: decideStats.id,
    cli: { path: ['decide', 'stats'] },
    render: {
      _tag: 'Text',
      lines: [
        'Decision history since {since} (Unix ms)  {truncated|map:true=partial range,*=full range}',
        {
          each: 'rows',
          lines: [
            '{caller}  {asked} asked  {answered} answered  {elapsedMs} ms  {costMicros} micros',
            '  {reviewed} reviewed  {overruled|default:unknown} overruled',
            { each: 'by', lines: ['  {decidedBy}  {count}'], empty: '  No answers' },
          ],
          empty: 'No requests recorded in this range.',
        },
      ],
    },
  },
  // Who asks the judge: a read every channel gets (`notre decide callers`), and what Settings › Decide lists.
  {
    _tag: 'Tool',
    operation: decisionCallersId,
    cli: { path: ['decide', 'callers'] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: '',
          lines: ['{active|map:true=on,*=off}  {plugin}/{id}  {question}', '[[     {operation}]][[  ({setting})]]'],
          empty: 'nothing asks the judge',
        },
      ],
    },
  },
]
