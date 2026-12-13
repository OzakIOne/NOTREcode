import type { PortalListed } from '../contracts.ts'

/**
 * What the Portals panel and the status chip both say about one portal row, in one place: the time it has left and how
 * a ticket URL opens in a tab. Its own module, so the status chip's chunk carries neither the panel nor its form.
 */

/** What a portal has left, in the user's words: `closed` and `expired` are states, not remaining time. */
export const timeLeft = (row: PortalListed, now: number): string => {
  if (row.closedAt !== null) return 'closed'
  if (row.status === 'expired' || row.expiresAt <= now) return 'expired'
  const minutes = Math.floor((row.expiresAt - now) / 60_000)
  const hours = Math.floor(minutes / 60)
  return hours === 0 ? `${minutes} min left` : `${hours} h ${minutes % 60} min left`
}

/** Opens `url` in a new tab and says whether the browser took it: a pop-up blocker answers null. */
export const openTab = (url: string): boolean => {
  const opened = globalThis.open?.(url, '_blank')
  if (opened === null || opened === undefined) return false
  // The portal's origin must not reach back into the shell through `window.opener`.
  opened.opener = null
  return true
}
