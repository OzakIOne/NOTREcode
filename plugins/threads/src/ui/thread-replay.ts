import { UiSchema } from '@effect/ui'
import { Message, ReplayMarker, ThreadReplay } from '@notrecode/threads/follow-contracts'
import { Schema } from 'effect'
import { ScrubberEvents } from './scrub.ts'

/**
 * A thread's Replay mode as state: the markers `threads.replay` answered (frozen at `through`), the playhead, play,
 * speed, zoom and filters, the messages the transcript draws at the playhead, and whom the playhead follows.
 *
 * What the mode does with an event is `step`, in `thread-replay-steps.ts`: a chunk of its own, fetched by the first
 * replay event (`thread-view-part.ts`), so the page's first load carries the state and the events alone. A page builds
 * both before a replay opens (the shell's presenter moves, the URL's `?at=`); it moves a playhead only afterwards.
 */

/** The transcript's page around the playhead: what one `messages.list` read hands the timeline. */
export const replayPageSize = 200

export const ThreadReplayState = Schema.Struct({
  status: Schema.Literals(['loading', 'ready', 'failed']),
  /** Why the index could not be read, in the page's words (`describeError`). */
  reason: Schema.String,
  markers: Schema.Array(ReplayMarker),
  through: Schema.Int,
  at: Schema.String,
  playing: Schema.Boolean,
  speed: Schema.Number,
  skipIdle: Schema.Boolean,
  zoom: Schema.Struct({ from: Schema.Number, to: Schema.Number }),
  filter: Schema.Struct({ actor: Schema.String, file: Schema.String }),
  /** The page of messages loaded around the playhead, oldest first. */
  messages: Schema.Array(Message),
  /** The person whose replay this one follows: where their playhead is, and whether this page left it to look around. */
  follow: Schema.NullOr(Schema.Struct({ participant: Schema.String, name: Schema.String, at: Schema.String, detached: Schema.Boolean })),
})
export type ThreadReplayState = typeof ThreadReplayState.Type

export const ThreadReplayEvent = UiSchema.TaggedEnum({
  /** Open on a marker id (`''`: the end). */
  Opened: { at: Schema.String },
  Loaded: { replay: ThreadReplay, messages: Schema.Array(Message) },
  Paged: { messages: Schema.Array(Message) },
  Failed: { reason: Schema.String },
  Scrubbed: { event: ScrubberEvents },
  Ticked: {},
  /** The followed person's playhead moved (or this page started following someone who replays). */
  Presented: { participant: Schema.String, name: Schema.String, at: Schema.String },
  Settled: {},
})
export type ThreadReplayEvent = typeof ThreadReplayEvent.Type

/** The marker the playhead stands on, when it stands on one. */
export const markerOf = (state: ThreadReplayState, at = state.at) => state.markers.find(marker => marker.id === at)

/** The last seq the transcript holds at the playhead: the marker's, or the replay's end. */
const playheadSeq = (state: ThreadReplayState) => markerOf(state)?.seq ?? state.through

/** The messages the transcript draws: everything loaded up to the playhead, never a message posted after it. */
export const replayTranscript = (state: ThreadReplayState): ReadonlyArray<Message> => {
  const seq = playheadSeq(state)
  return state.messages.filter(message => message.seq <= seq)
}
