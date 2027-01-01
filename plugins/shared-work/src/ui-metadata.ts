import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * Shared, one step inside Workstreams (`workstream.pages`): the entry in the Work header and the page behind it come from
 * this plugin together, so with shared-work off neither shows.
 */
export const sharedPage = {
  _tag: 'SlotItem',
  plugin: 'shared-work',
  slot: 'workstream.pages',
  id: 'shared-work.shared',
  rank: 100,
  title: 'Shared',
  source: { _tag: 'Island', module: '@notrecode/shared-work/ui/shared' },
} satisfies UiContribution

/**
 * The task open in the Workstreams sheet (`workstream.item`), under its threads: the exact text the maintainer's list
 * would carry, and Share on that one task. Workstreams declares the slot and names none of the operations behind it; this
 * item declares the ones it reads, so the page leaves it out while shared work is off and the sheet draws as it always
 * did. With shared work off there is no item, no empty row and no button that would refuse.
 */
export const sharedItem = {
  _tag: 'SlotItem',
  plugin: 'shared-work',
  slot: 'workstream.item',
  id: 'shared-work.item',
  rank: 100,
  title: 'Shared',
  requires: ['sharedWork.list', 'sharedWork.preview', 'sharedWork.share'],
  source: { _tag: 'Island', module: '@notrecode/shared-work/ui/item' },
} satisfies UiContribution
