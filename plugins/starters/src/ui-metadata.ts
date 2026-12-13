import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The empty thread's starter tasks, above its composer card: in the composer region after the send notices and before the
 * card. Only a new thread (`threadId` empty) whose first-run card is gone (`firstRun` `done`, the shell's word for "the
 * card handed over") draws it, so a thread that exists and the first-run page load none of its code.
 */
export const startersSlot = {
  _tag: 'SlotItem',
  plugin: 'starters',
  slot: 'thread.composer',
  id: 'starters.tasks',
  title: 'Starter tasks',
  after: ['core:notices'],
  before: ['core:composer'],
  when: [
    { param: 'threadId', equals: '' },
    { param: 'firstRun', equals: 'done' },
  ],
  requires: ['starters.list'],
  source: { _tag: 'Island', module: '@notrecode/starters/ui/starters' },
} satisfies UiContribution
