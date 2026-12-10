/** Linear's compact age: `now`, `12m`, `3h`, `2d`, `5w`, `4mo`, `2y`; `''` when the date is unknown. */
export const compactAge = (date: number | null | undefined, now: number) => {
  if (date === null || date === undefined) return ''
  const minutes = Math.max(0, Math.floor((now - date) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 14) return `${days}d`
  if (days < 60) return `${Math.floor(days / 7)}w`
  if (days < 365) return `${Math.floor(days / 30)}mo`
  return `${Math.floor(days / 365)}y`
}
