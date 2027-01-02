import { Match } from 'effect'
import { Scrub, type ScrubberEvents } from './scrub.ts'
import { markerOf, type ThreadReplayEvent, type ThreadReplayState } from './thread-replay.ts'

/**
 * What a thread's Replay mode does with an event, pure: the mode's state after it, and what to do next as data
 * (`ReplayEffect`), so the thread view only turns those into its Commands — the URL, a page of messages, the edit's tool
 * row, the presenter's moves.
 *
 * Its own chunk, fetched by the first replay event (`thread-view-part.ts`): a page that never replays never reads it.
 */

type ReplayEffect =
  | { readonly _tag: 'Load'; readonly at: string }
  | { readonly _tag: 'Page'; readonly seq: number }
  | { readonly _tag: 'Url'; readonly at: string | null }
  | { readonly _tag: 'Reveal'; readonly callId: string }

interface ReplayStep {
  /** `null`: the mode closed. */
  readonly state: ThreadReplayState | null
  readonly effects: ReadonlyArray<ReplayEffect>
}

const opening = (at: string): ThreadReplayState => ({
  status: 'loading',
  reason: '',
  markers: [],
  through: 0,
  at,
  playing: false,
  speed: 1,
  skipIdle: true,
  zoom: Scrub.fit,
  filter: Scrub.noFilter,
  messages: [],
  follow: null,
})

/** The page of messages holds the playhead's seq, or the read that brings it. */
const pageFor = (state: ThreadReplayState, seq: number): ReadonlyArray<ReplayEffect> => {
  const first = state.messages[0]?.seq
  const last = state.messages.at(-1)?.seq
  if (first === undefined || last === undefined) return seq > 0 ? [{ _tag: 'Page', seq }] : []
  const before = seq < first && first > 1
  const after = seq > last && last < state.through
  return before || after ? [{ _tag: 'Page', seq }] : []
}

/** Moves the playhead: the URL follows, the page holding it is read, and an edit or a tool call opens its row. */
const moveTo = (state: ThreadReplayState, at: string, options: { readonly playing?: boolean; readonly local: boolean }): ReplayStep => {
  const marker = markerOf(state, at)
  if (marker === undefined) return { state, effects: [] }
  const follow = state.follow === null || !options.local ? state.follow : { ...state.follow, detached: true }
  const next = { ...state, at, playing: options.playing ?? false, follow }
  if (at === state.at) return { state: next, effects: [] }
  return {
    state: next,
    effects: [
      { _tag: 'Url', at },
      ...pageFor(state, marker.seq),
      ...(marker.callId !== null && (marker.kind === 'edit' || marker.kind === 'tool') ? [{ _tag: 'Reveal' as const, callId: marker.callId }] : []),
    ],
  }
}

const scrubbed = (state: ThreadReplayState, event: typeof ScrubberEvents.Type): ReplayStep => {
  return Match.valueTags(event, {
    Sought: (event): ReplayStep => moveTo(state, event.at, { local: true }),
    Stepped: (event): ReplayStep => {
      const target = Scrub.step({ markers: state.markers, at: state.at, by: event.by, filter: state.filter })
      return target === undefined ? { state: { ...state, playing: false }, effects: [] } : moveTo(state, target.id, { local: true })
    },
    Played: (event): ReplayStep => ({ state: { ...state, playing: event.playing }, effects: [] }),
    Sped: (event): ReplayStep => ({ state: { ...state, speed: event.speed }, effects: [] }),
    Zoomed: (event): ReplayStep => ({ state: { ...state, zoom: { from: event.from, to: event.to } }, effects: [] }),
    Filtered: (event): ReplayStep => ({ state: { ...state, filter: { actor: event.actor, file: event.file } }, effects: [] }),
    SkippedIdle: (event): ReplayStep => ({ state: { ...state, skipIdle: event.on }, effects: [] }),
    Rejoined: (): ReplayStep =>
      state.follow === null ? { state, effects: [] } : moveTo({ ...state, follow: { ...state.follow, detached: false } }, state.follow.at, { local: false }),
    Closed: (): ReplayStep => ({ state: null, effects: [{ _tag: 'Url', at: null }] }),
  })
}

export const step = (state: ThreadReplayState | null, event: ThreadReplayEvent): ReplayStep => {
  if (event._tag === 'Opened')
    return state === null ? { state: opening(event.at), effects: [{ _tag: 'Load', at: event.at }] } : moveTo(state, event.at, { local: true })
  if (event._tag === 'Presented') {
    const base = state ?? opening(event.at)
    const follow = { participant: event.participant, name: event.name, at: event.at, detached: base.follow?.detached ?? false }
    const followed = { ...base, follow }
    if (state === null) return { state: followed, effects: [{ _tag: 'Load', at: event.at }] }
    // A marker this reader cannot see moves nothing: the presenter's index may hold what this one's redacts.
    if (followed.status !== 'ready' || follow.detached || markerOf(followed, event.at) === undefined) return { state: followed, effects: [] }
    return moveTo(followed, event.at, { local: false })
  }
  if (state === null) return { state, effects: [] }
  return Match.valueTags(event, {
    Loaded: (event): ReplayStep => {
      const wanted = event.replay.markers.find(marker => marker.id === state.at) ?? event.replay.markers.at(-1)
      const ready: ThreadReplayState = {
        ...state,
        status: 'ready',
        markers: event.replay.markers,
        through: event.replay.through,
        at: wanted?.id ?? '',
        messages: event.messages,
      }
      return { state: ready, effects: wanted === undefined ? [] : [{ _tag: 'Url', at: wanted.id }] }
    },
    Paged: (event): ReplayStep => ({ state: { ...state, messages: event.messages }, effects: [] }),
    Failed: (event): ReplayStep => ({ state: { ...state, status: 'failed', reason: event.reason }, effects: [] }),
    Scrubbed: (event): ReplayStep => scrubbed(state, event.event),
    Ticked: (): ReplayStep => {
      if (!state.playing) return { state, effects: [] }
      const next = Scrub.step({ markers: state.markers, at: state.at, by: 1, filter: state.filter })
      return next === undefined ? { state: { ...state, playing: false }, effects: [] } : moveTo(state, next.id, { playing: true, local: false })
    },
    Settled: (): ReplayStep => ({ state, effects: [] }),
  })
}
