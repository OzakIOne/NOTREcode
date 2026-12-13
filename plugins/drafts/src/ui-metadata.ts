import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The shared thread composer (plan invite-collab C7): the composer draws `thread.composer.binder` inside its form, and
 * this item binds the field to the thread's composer draft once a second person watches the thread. An island, so the
 * presence gate loads with the composer and Yjs only once the thread is shared.
 */
export const composerBinder = {
  _tag: 'SlotItem',
  plugin: 'drafts',
  slot: 'thread.composer.binder',
  id: 'drafts.composer-binder',
  rank: 50,
  title: 'Shared composer',
  requires: ['drafts.open', 'drafts.watch'],
  source: { _tag: 'Island', module: '@notrecode/drafts/ui/composer-binder' },
} satisfies UiContribution
