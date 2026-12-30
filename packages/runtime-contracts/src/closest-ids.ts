/** Edit distance, the typo's own measure: `threads.lst` is one edit from `threads.list`. */
const editDistance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const current = [row]
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      current.push(Math.min((previous[column] ?? 0) + 1, (current[column - 1] ?? 0) + 1, (previous[column - 1] ?? 0) + cost))
    }
    previous = current
  }
  return previous[right.length] ?? left.length
}

/**
 * Closest ids first, so an unknown id says what was probably meant: at most three edits, then the typo's own group, then
 * an id that contains the other. One helper for `ops run`, `ops describe`, `notre tool`, the config warning and `notre doctor`.
 *
 * `maxEdits` makes a suggestion strict: only ids within that many edits, and no group or containment fallback. The config
 * warning uses it (`maxEdits: 2`), so a leftover `cache` is not "meant" as the unrelated `acp`.
 */
export const closestIds = (wanted: string, ids: ReadonlyArray<string>, limit = 3, options: { readonly maxEdits?: number } = {}): ReadonlyArray<string> => {
  const maxEdits = options.maxEdits ?? 3
  const near = ids
    .map(id => ({ id, distance: editDistance(wanted, id) }))
    .filter(candidate => candidate.distance <= maxEdits)
    .sort((left, right) => left.distance - right.distance || left.id.localeCompare(right.id))
    .slice(0, limit)
    .map(candidate => candidate.id)
  if (near.length > 0 || options.maxEdits !== undefined) return near
  const [group] = wanted.split('.')
  const sameGroup = ids.filter(id => id.startsWith(`${group}.`))
  const containing = ids.filter(id => id.includes(wanted) || wanted.includes(id))
  return [...new Set([...sameGroup, ...containing])].slice(0, limit)
}
