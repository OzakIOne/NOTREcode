import { instructionsResolve } from '@notrecode/instructions/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { ContentHash } from '@notrecode/kernel/hash'
import { Effect } from 'effect'
import { workstreamAsksCapture, workstreamLink } from './contracts.ts'

/**
 * What every agent is told while workstreams are on (owner, 2026-12-23: "if u cant do somth right now then we need to
 * fill workstream items; maybe this should be part of the workstream plugin provided instructions"). Every turn pays for
 * it, so it is one rule for work put off, one for work finished, and how to follow them.
 */
export const putOffInstructions = [
  '## Work you put off',
  '',
  'When you will not finish in this turn something you were asked to do or found worth doing, record it before the turn ends. A line in your reply or in a mail is not a record.',
  '- Look first: `workstream.board` shows what is recorded, and a second line for the same work is noise.',
  '- Add `- [ ] <what is left; what starts it again> ^<id>` to the work file of the plan it belongs to (a new id: 8 lowercase letters or digits, without i, l, o or u), with the words of the person who asked or the id of their ask.',
  "- What it waits on is a link, not words. A decision is `questions.ask` with `wait: false` and `links: [{kind: 'check', value: <item id>}]` for every item it holds, never only a question in your reply; another item is `waits:<id>` on the line. The board frees the item when the answer or that item comes, and lists it under `freed`.",
  '- With no such file, record that person’s message with `workstream.asks.capture` (`apply: true`). Only a person’s words are an ask.',
  '- Link this thread to it with `workstream.link`, and name its id in your answer.',
  '',
  '## Work you finished',
  '',
  'Tick a finished line and name its proof (the check you ran, the commit). When the work of an ask linked to this thread is finished and checked, mark it with `workstream.asks.built` (`apply: true`) before you report, committed or not. Until then the person reads it as in progress. Then read `freed` on the board: each item there waits on nothing any more; start it or say why not.',
].join('\n')

/** Adds the rule to every resolution, as a global document of its own; an agent that cannot record anything is not told to. */
export const workstreamInstructions = contribute(instructionsResolve).finalize({
  name: 'workstream-put-off',
  map: output =>
    Effect.succeed({
      ...output,
      documents: [
        ...output.documents,
        {
          path: 'notrecode:workstream',
          scope: 'global' as const,
          content: putOffInstructions,
          reason: { _tag: 'Contributed' as const, plugin: 'workstream' },
          hash: ContentHash.short(putOffInstructions),
          tools: [workstreamAsksCapture.id, workstreamLink.id],
        },
      ],
    }),
})
