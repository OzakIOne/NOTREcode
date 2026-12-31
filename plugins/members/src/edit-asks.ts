import type { ShareRequest } from './contracts.ts'

const hour = 60 * 60_000
const day = 24 * hour

/**
 * How often a person may ask to edit a thread (the ask council's round 2, 30 Dec): an ask nobody answers closes after a
 * week; after a refusal the same person waits a day; two refusals in a row on one thread stop their asks there until
 * someone who may share it shares it with them; one person asks at most five times a day across every thread; and at
 * most ten asks wait on one thread.
 */
const editAskLimits = { open: 7 * day, afterRefusal: day, refusals: 2, perDay: 5, perThread: 10 } as const

/** What the next ask to edit by one person on one thread does: a new request, the one that waits, or a refusal. */
export type EditAskRule =
  | { readonly _tag: 'Ask' }
  | { readonly _tag: 'Waiting'; readonly request: ShareRequest }
  | { readonly _tag: 'Refused'; readonly message: string; readonly hint: string }

/** An ask to edit still waiting for an answer: nobody decided it and its week is not over. */
export const waitsForAnswer = (request: ShareRequest, now: number): boolean =>
  request.kind === 'write' && request.status === 'pending' && now - request.createdAt < editAskLimits.open

/** A time the asker reads, in the server's terms: the minute, in UTC, since the server cannot know the asker's zone. */
const at = (millis: number): string => `${new Date(millis).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/**
 * Decides one ask to edit from the requests already stored. `onThread` are the thread's requests, `byPerson` every
 * request the person made on any thread; both oldest first.
 */
export const editAskRule = (options: {
  readonly person: string
  readonly onThread: ReadonlyArray<ShareRequest>
  readonly byPerson: ReadonlyArray<ShareRequest>
  readonly now: number
}): EditAskRule => {
  const { person, now } = options
  const asks = options.onThread.filter(row => row.kind === 'write')
  const mine = asks.filter(row => row.createdBy === person)
  const waiting = mine.find(row => waitsForAnswer(row, now))
  if (waiting !== undefined) return { _tag: 'Waiting', request: waiting }

  // The refusals since the last time an ask was allowed: an allow starts the count again.
  const lastAllowed = mine.findLastIndex(row => row.status === 'allowed')
  const refusals = mine.slice(lastAllowed + 1).filter(row => row.status === 'denied')
  if (refusals.length >= editAskLimits.refusals)
    return {
      _tag: 'Refused',
      message: `${person} was refused twice and may not ask to edit this thread again`,
      hint: 'Your last two asks to edit were refused, so you cannot ask again here. If you still need it, talk to someone who may share the thread: they can share it with you directly.',
    }
  const lastRefusal = refusals.at(-1)
  const refusedAt = lastRefusal?.decidedAt ?? undefined
  if (refusedAt !== undefined && now < refusedAt + editAskLimits.afterRefusal)
    return {
      _tag: 'Refused',
      message: `${person} was refused less than a day ago`,
      hint: `Your ask to edit was refused. You can ask again from ${at(refusedAt + editAskLimits.afterRefusal)}.`,
    }

  const today = options.byPerson.filter(row => row.kind === 'write' && now - row.createdAt < day)
  if (today.length >= editAskLimits.perDay)
    return {
      _tag: 'Refused',
      message: `${person} asked to edit ${today.length} times in a day`,
      // SAFETY: `today` holds at least `perDay` rows, so it has a first one.
      hint: `You asked to edit five times in a day. You can ask again from ${at((today[0] as ShareRequest).createdAt + day)}.`,
    }

  const open = asks.filter(row => waitsForAnswer(row, now))
  if (open.length >= editAskLimits.perThread)
    return {
      _tag: 'Refused',
      message: `${open.length} asks to edit already wait on this thread`,
      hint: 'Ten asks to edit already wait on this thread. Ask again once those who may share it have answered some of them.',
    }

  return { _tag: 'Ask' }
}
