import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * Who else watches the thread, in its header (owner round 40): an avatar stack that opens the people list and follows
 * one of them. An island, so the page loads `./ui/watching` only where a thread header draws it. Drawn, it renews this
 * page's watch: a phone's header keeps it out of the ⋯ (`pinned`).
 */
export const watchingChip = {
  _tag: 'SlotItem',
  plugin: 'presence',
  slot: 'thread.header.actions',
  id: 'presence.watching',
  title: 'Watching',
  pinned: true,
  source: { _tag: 'Island', module: '@notrecode/presence/ui/watching' },
} satisfies UiContribution
