interface Spent {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly cacheWriteTokens?: number | undefined
  readonly costMicros: number
}

/** What a CLI wrote to its prompt cache, for an event or a running total: left out when it names none. */
const cacheWrites = (tokens: number | undefined): { readonly cacheWriteTokens?: number } =>
  tokens === undefined || tokens < 1 ? {} : { cacheWriteTokens: Math.trunc(tokens) }

/**
 * What a running total grew by since `base`. Cache writes are part of the input, so they never outgrow the input that was
 * not read from the cache: a base kept before its CLI's writes were read has none, and all the session's earlier writes
 * would count as this turn's.
 */
const since = (total: Spent, base: Spent) => {
  const inputTokens = Math.max(0, total.inputTokens - base.inputTokens)
  const cachedTokens = Math.max(0, total.cachedTokens - base.cachedTokens)
  const written = Math.max(0, (total.cacheWriteTokens ?? 0) - (base.cacheWriteTokens ?? 0))
  return {
    inputTokens,
    outputTokens: Math.max(0, total.outputTokens - base.outputTokens),
    cachedTokens,
    cacheWriteTokens: Math.min(written, Math.max(0, inputTokens - cachedTokens)),
    costMicros: Math.max(0, total.costMicros - base.costMicros),
  }
}

export const Spend = { cacheWrites, since }
