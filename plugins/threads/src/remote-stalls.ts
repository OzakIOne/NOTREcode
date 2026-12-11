import { Duration, Option, Schema } from 'effect'

/**
 * The message extension a turn on a fleet worker posts when its stream went silent for `remoteStallMs`: every channel
 * (web and TUI timelines, `mao threads show`) reads the same line, so a "Working" with no updates says what it knows
 * and what to do instead of spinning. It reports only: the turn keeps running.
 */
export const remoteStallPartKind = 'agent.remote-stall'

const RemoteStall = Schema.Struct({
  runId: Schema.String,
  /** The fleet worker the turn's CLI runs on. */
  workerId: Schema.String,
  silentForMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
type RemoteStall = typeof RemoteStall.Type

const decodeStall = Schema.decodeUnknownOption(RemoteStall)

/** An `agent.remote-stall` part's data; undefined when it does not decode. */
const decode = (data: unknown): RemoteStall | undefined => Option.getOrUndefined(decodeStall(data))

/** Whole seconds once it is a second or more: "1m", "1m 30s", never "1m 0s 12ms". */
const silence = (ms: number) => Duration.format(Duration.millis(ms < 1000 ? ms : Math.round(ms / 1000) * 1000))

/** One line a timeline or a transcript draws for a silent remote turn: the fact, the likely causes, the next step. */
const describe = (stall: RemoteStall): string =>
  `No output from ${stall.workerId} for ${silence(stall.silentForMs)}: its CLI may be waiting on something, or the link to ${stall.workerId} stalled. Check the worker with \`mao fleet workers\`, or stop the turn.`

export const RemoteStalls = { decode, describe } as const
