import type { AskLine } from './markdown.ts'

/**
 * The one query that says an ask is going stale (WH30): answered or decided and not built after 12 h, built and not
 * landed after 24 h, landed and not closed after 48 h (one nudge, then weekly, at most 3 a day), and 14 days without
 * movement becomes a proposed `declined` with the reason in words. A provisional ask (`dupe:` set) never counts: the
 * canonical one does. Pure and deterministic over the times the caller supplies.
 */

const hour = 3_600_000
const day = 24 * hour

export type StaleAsk = {
  readonly id: AskLine['id']
  readonly text: string
  readonly state: AskLine['state']
  readonly owner: AskLine['owner']
  readonly answer: string | null
  readonly revs: ReadonlyArray<string>
  readonly dupe: string | null
}

interface StaleMessage {
  readonly seq: number
  readonly at: number
}

interface RevTime {
  readonly id: string
  readonly at: number
}

type StaleKind = 'answered-not-built' | 'built-not-landed' | 'landed-not-closed'

interface StaleFlag {
  readonly id: AskLine['id']
  readonly text: string
  readonly state: AskLine['state']
  readonly kind: StaleKind
  /** When the state's evidence moved: the reply's message time or the commit's time. */
  readonly since: number
  readonly ageMs: number
  readonly owner: AskLine['owner']
}

interface ExpiredAsk {
  readonly id: AskLine['id']
  readonly text: string
  readonly state: 'declined'
  readonly since: number
  readonly reason: string
}

interface StaleView {
  readonly flags: ReadonlyArray<StaleFlag>
  readonly agentLines: ReadonlyArray<StaleFlag>
  readonly nudges: ReadonlyArray<StaleFlag>
  readonly expired: ReadonlyArray<ExpiredAsk>
  /** Median time from the answer to the person closing or declining, in ms; null while no ask has closed. */
  readonly medianCloseMs: number | null
}

const atOfMessage = (ask: StaleAsk, messages: ReadonlyArray<StaleMessage>): number | null => {
  if (ask.answer === null || !ask.answer.startsWith('#')) return null
  const seq = Number(ask.answer.slice(1))
  return messages.find(message => message.seq === seq)?.at ?? null
}

const atOfRevs = (ask: StaleAsk, revs: ReadonlyArray<RevTime>): number | null => {
  const times = ask.revs.flatMap(rev => revs.flatMap(each => (each.id === rev ? [each.at] : [])))
  return times.length === 0 ? null : Math.max(...times)
}

/** When the state's evidence happened; null means unknown, and an unknown clock never flags. */
const evidenceAt = (ask: StaleAsk, messages: ReadonlyArray<StaleMessage>, revs: ReadonlyArray<RevTime>): number | null => {
  if (ask.state === 'answered' || ask.state === 'decided' || ask.state === 'closed-by-owner') return atOfMessage(ask, messages)
  if (ask.state === 'built' || ask.state === 'landed') return atOfRevs(ask, revs)
  return null
}

const nudgeDue = (ageMs: number, landedHours: number, nudgeDays: number): boolean =>
  ageMs >= landedHours * hour && (ageMs - landedHours * hour) % (nudgeDays * day) < day

const dateOf = (millis: number) => new Date(millis).toISOString().slice(0, 10)

const median = (values: ReadonlyArray<number>): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? null
  const left = sorted[middle - 1]
  const right = sorted[middle]
  return left === undefined || right === undefined ? null : (left + right) / 2
}

/** Which staleness rule an ask's age trips, if any: answered and not built, built and not landed, landed and not closed. */
const kindOf = (
  state: AskLine['state'],
  ageMs: number,
  thresholds: { readonly answeredHours: number; readonly builtHours: number; readonly landedHours: number },
): StaleKind | null => {
  if ((state === 'answered' || state === 'decided') && ageMs >= thresholds.answeredHours * hour) return 'answered-not-built'
  if (state === 'built' && ageMs >= thresholds.builtHours * hour) return 'built-not-landed'
  if (state === 'landed' && ageMs >= thresholds.landedHours * hour) return 'landed-not-closed'
  return null
}

const compute = (input: {
  readonly asks: ReadonlyArray<StaleAsk>
  readonly messages: ReadonlyArray<StaleMessage>
  readonly revs: ReadonlyArray<RevTime>
  readonly now: number
  readonly since?: number | undefined
  readonly answeredHours: number
  readonly builtHours: number
  readonly landedHours: number
  readonly expireDays: number
  readonly nudgeDays: number
  readonly maxAgentLines: number
  readonly maxNudges: number
}): StaleView => {
  const flags: Array<StaleFlag> = []
  const expired: Array<ExpiredAsk> = []
  const closes: Array<number> = []
  for (const ask of input.asks) {
    if (ask.dupe !== null) continue
    const since = evidenceAt(ask, input.messages, input.revs)
    if (since === null) continue
    const ageMs = input.now - since
    if (ageMs < 0) continue
    if (ask.state === 'closed-by-owner' || ask.state === 'declined') closes.push(ageMs)
    const kind = kindOf(ask.state, ageMs, input)
    if (kind !== null) flags.push({ id: ask.id, text: ask.text, state: ask.state, kind, since, ageMs, owner: ask.owner })
    if (ask.state !== 'closed-by-owner' && ask.state !== 'declined' && ageMs >= input.expireDays * day)
      expired.push({ id: ask.id, text: ask.text, state: 'declined', since, reason: `no movement since ${dateOf(since)}` })
  }
  const ordered = flags.sort((left, right) => (left.since === right.since ? (left.id < right.id ? -1 : 1) : left.since - right.since))
  const since = input.since
  const changed = since === undefined ? ordered : ordered.filter(flag => flag.since >= since)
  const deliberation = ordered.filter(flag => flag.kind === 'landed-not-closed' && nudgeDue(flag.ageMs, input.landedHours, input.nudgeDays))
  return {
    flags: ordered,
    agentLines: changed.slice(0, input.maxAgentLines),
    nudges: deliberation.slice(0, input.maxNudges),
    expired: expired.sort((left, right) => (left.since === right.since ? (left.id < right.id ? -1 : 1) : left.since - right.since)),
    medianCloseMs: median(closes),
  }
}

export const WorkstreamStale = { compute }
