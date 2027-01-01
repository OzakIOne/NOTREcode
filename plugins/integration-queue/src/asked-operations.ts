import type { AskedOperations } from '@notrecode/web-plugin/asked-operations'
import { landingEnqueue } from './contracts.ts'

/**
 * The operations of this plugin a question may run, declared where the plugin's web data lives
 * (`@notrecode/web-plugin/asked-operations`): an island asks the page to ask a person, and the page runs the operation
 * this declares, in this plugin's own words. The page holds the run, so a control that unmounts as its question opens —
 * a chip inside a ⋯ menu — still lands what it asked.
 *
 * The page never imports this module by name: `node tooling/plugin-islands/main.ts` writes the table it loads it by
 * (`apps/web/src/web/asked-operations.gen.ts`), so the page names no plugin and holds none of these words.
 */
export const askedOperations = {
  'landing.enqueue': {
    run: (client, input) => client.invoke(landingEnqueue, input),
    said: 'Queued',
    // The one refusal a person fixes in Settings: the queue is a plugin, and a plugin that is off answers nothing.
    refused: 'The landing queue is off. Enable integration-queue in Settings to land.',
  },
} satisfies AskedOperations
