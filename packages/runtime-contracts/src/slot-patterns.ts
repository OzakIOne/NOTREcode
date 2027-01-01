import type { PatternTest } from '@notrecode/kernel/pattern-sync'

/** Filled by the contribution decoder in its lazy chunk. The shell only needs the compiled tests. */
export const slotPatterns = new Map<string, PatternTest>()
