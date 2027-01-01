import { Schema } from 'effect'

export const decodeEnded = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      threadId: Schema.NullOr(Schema.String),
      kind: Schema.String,
      state: Schema.Literals(['completed', 'cancelled', 'failed']),
      createdAt: Schema.Number,
      updatedAt: Schema.Number,
    }),
  ),
)

export interface RunWindow {
  readonly runId: string
  readonly threadId: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface RunCall {
  readonly account?: string | null
  readonly run: string
  readonly provider: string
  readonly model: string
  readonly participant: string
  readonly tokens: number
  readonly measured: number
}

export const callLimit = 10000

/** A change of route must not count one run twice or credit its last model with the whole turn. */
export const runStats = (
  turns: ReadonlyArray<{ readonly runId: string; readonly state: string; readonly createdAt: number; readonly updatedAt: number }>,
  calls: ReadonlyArray<RunCall>,
) => {
  const byRun = Map.groupBy(calls, call => call.run)
  const samples = turns.map(turn => {
    const records = byRun.get(turn.runId) ?? []
    const first = records[0]
    const mixed = records.some(r => r.model !== first?.model || r.provider !== first?.provider || r.participant !== first?.participant)
    const route = first === undefined || mixed ? null : { model: first.model, provider: first.provider, harness: first.participant }
    const tokens = first === undefined || records.some(r => !r.measured) ? null : records.reduce((n, r) => n + r.tokens, 0)
    return { route, mixed, tokens, state: turn.state, ms: turn.updatedAt - turn.createdAt }
  })
  return Array.from(Map.groupBy(samples, s => JSON.stringify([s.route, s.mixed])).values(), group => {
    const durations = group
      .map(s => s.ms)
      .filter(ms => ms >= 0)
      .sort((a, b) => a - b)
    const tokens = group.flatMap(s => (s.tokens === null ? [] : [s.tokens]))
    const count = (state: string) => group.filter(s => s.state === state).length
    return {
      route: group[0]?.route ?? null,
      mixed: group[0]?.mixed ?? false,
      runs: group.length,
      completed: count('completed'),
      stopped: count('cancelled'),
      failed: count('failed'),
      medianMs: durations[Math.ceil(durations.length / 2) - 1] ?? null,
      p90Ms: durations[Math.ceil(durations.length * 0.9) - 1] ?? null,
      measuredRuns: tokens.length,
      tokensPerRun: tokens.length === 0 ? null : tokens.reduce((a, b) => a + b, 0) / tokens.length,
    }
  })
}
