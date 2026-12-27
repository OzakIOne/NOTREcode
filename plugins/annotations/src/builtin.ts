import { Schema } from 'effect'

/**
 * The drafts' bounds are fixed (`contracts.ts`); `showSent` is a per-thread choice to keep the caller's sent annotations
 * underlined in the thread and open their sheet. Off by default.
 */
const AnnotationsOptions = Schema.Struct({
  showSent: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Show the annotations you already sent, underlined with a dotted line in the thread and opening their quote and answer on a press. Default false.',
  }),
})

/**
 * The `annotations` built-in entry, as data (the runtime builds it with its own `builtin()`, `distribution-entries.ts`).
 * On by default: it spends nothing until a person annotates, and it needs the threads plugin, whose messages carry the
 * quotes.
 */
export const annotationsBuiltin = {
  id: 'annotations',
  description: 'Select a passage of a thread, comment on it, and send the quote with your next message.',
  enabledByDefault: true,
  config: AnnotationsOptions,
  threadSettings: ['showSent'],
  manifest: {
    tags: ['ui', 'collaboration'] as const,
    area: 'general' as const,
    name: 'Annotations',
    requires: { plugins: ['threads'] },
    capabilities: { operations: ['annotations.*'] },
  },
  // The plugin stays lazily imported: a boot never evaluates it until the entry is enabled.
  load: async () => {
    const { annotationsPlugin } = await import('./index.ts')
    return [annotationsPlugin()]
  },
}
