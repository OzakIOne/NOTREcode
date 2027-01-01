import { Effect } from 'effect'

/** Callers outside synchronous schema checks and page draws load the engine on first use. */
const engine = Effect.promise(() => import('./pattern-sync.ts'))

export const compilePattern = Effect.fnUntraced(function* (source: string, flags = '') {
  const { compilePatternSync } = yield* engine
  return yield* Effect.fromResult(compilePatternSync(source, flags))
})
