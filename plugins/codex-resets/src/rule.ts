const minute = 60000
const hour = 60 * minute
/** How old the kept list of saved resets may get before Codex is asked again. */
const refresh = 30 * minute

export interface SavedReset {
  readonly credit: string
  readonly expiresAt: number | null
  /** Sent to Codex once already, whatever came back: it is never sent again by itself. */
  readonly tried: boolean
}

export interface Look {
  readonly now: number
  readonly minutes: number
  /** The account's own weekly maximum, or 100 without one. */
  readonly limit: number
  /** Null while the usage is unknown or its week has ended. */
  readonly week: { readonly usedPercent: number; readonly refillsAt: number } | null
  /** When the refusal Codex gave this account ends. */
  readonly refusedUntil: number | null
  readonly news: 'none' | 'announced' | 'unknown'
  /** A reset was used and the usage has not been seen below the limit since. */
  readonly awaitingDrop: boolean
  readonly resets: ReadonlyArray<SavedReset>
}

/** What NOTREcode keeps of its last looks at Codex. */
export interface Kept {
  /** When Codex was last started for this account; null before the first time. */
  readonly at: number | null
  /** Reads that failed in a row. */
  readonly failures: number
  /** The occasion the last look was for. */
  readonly occasion: string | null
}

export type Wait = 'usage unknown' | 'announcements unknown' | 'reset announced' | 'refill near'
export type Verdict =
  | { readonly use: SavedReset; readonly why: 'expiry' | 'week' }
  | { readonly use: null; readonly why: Wait | 'not used up' | 'already used' | 'no reset' }

/** When a saved reset is used by itself: before it expires, or when the week is used up and nothing free is near. */
export class ResetRule {
  /** Why the used-up week is no reason to use a reset now. A person who presses anyway is told the same and decides. */
  static wait({ week, now, news }: Pick<Look, 'week' | 'now' | 'news'>): Wait | null {
    if (!week) return 'usage unknown'
    if (news !== 'none') return news === 'announced' ? 'reset announced' : 'announcements unknown'
    return week.refillsAt <= now + 12 * hour ? 'refill near' : null
  }

  /** The usage is clearly below the limit again; 99 % of a whole week can still be a refused one. */
  static dropped({ week, limit }: Pick<Look, 'week' | 'limit'>) {
    return week !== null && week.usedPercent < Math.min(limit, 99)
  }

  private static first({ resets, now }: Pick<Look, 'resets' | 'now'>) {
    return ResetRule.inOrder(resets).find(reset => !reset.tried && (reset.expiresAt === null || reset.expiresAt > now))
  }

  private static expires(first: SavedReset | undefined, { now, minutes }: Pick<Look, 'now' | 'minutes'>) {
    return !!first && first.expiresAt !== null && first.expiresAt - now <= minutes * minute
  }

  private static usedUp({ week, limit, refusedUntil }: Look) {
    if (!week) return false
    // A maximum of 0 % means the account is not to be used: a fresh week changes nothing for it.
    if (limit <= 0) return false
    // Codex can refuse for the week while the reading still says 99 %. The refusal must end with this week: another window's says nothing here.
    const refused = week.usedPercent >= 99 && refusedUntil !== null && Math.abs(refusedUntil - week.refillsAt) <= minute
    return week.usedPercent >= limit || refused
  }

  /** The one that expires first on top, those without a known date last. */
  static inOrder<T extends Pick<SavedReset, 'expiresAt'>>(resets: ReadonlyArray<T>) {
    const end = (reset: T) => reset.expiresAt ?? Number.MAX_SAFE_INTEGER

    return resets.toSorted((a, b) => end(a) - end(b))
  }

  static decide(look: Look): Verdict {
    const first = ResetRule.first(look)
    if (!first) return { use: null, why: 'no reset' }
    if (ResetRule.expires(first, look)) return { use: first, why: 'expiry' }
    const wait = ResetRule.wait(look)
    if (wait === 'usage unknown') return { use: null, why: wait }
    if (!ResetRule.usedUp(look)) return { use: null, why: 'not used up' }
    if (look.awaitingDrop) return { use: null, why: 'already used' }
    return wait ? { use: null, why: wait } : { use: first, why: 'week' }
  }

  /** What in the stored state may make the used-up week a reason, named so that the same one is looked at once. */
  static occasion(held: Look) {
    const refused = held.refusedUntil !== null && held.refusedUntil > held.now
    if (refused || ResetRule.usedUp(held)) return [held.limit, refused ? Math.round((held.refusedUntil ?? 0) / hour) : '', held.news].join(' ')

    return held.awaitingDrop && ResetRule.dropped(held) ? 'dropped' : null
  }

  /**
   * Whether Codex has to be started this minute, from stored state alone. The look that follows reads everything again
   * and decides on that. Close to an expiry every minute counts, so neither the list's age nor a failed read delays it.
   */
  static due(held: Look, { at, failures, occasion }: Kept) {
    if (at === null || at > held.now || ResetRule.expires(ResetRule.first(held), held)) return true
    const age = held.now - at
    if (failures > 0) return age >= Math.min(refresh, 2 ** (failures - 1) * minute)
    const current = ResetRule.occasion(held)

    return age >= refresh || (current !== null && current !== occasion)
  }
}
