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
