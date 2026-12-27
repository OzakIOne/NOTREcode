/** A subsequence match of `query` in `text`, scored so adjacent and word-start matches win. */
const scoreOf = (query: string, text: string): number | null => {
  const needle = query.toLowerCase()
  const haystack = text.toLowerCase()
  if (needle === '') return 0
  let from = 0
  let score = 0
  let previous = -2
  for (const character of needle) {
    const index = haystack.indexOf(character, from)
    if (index < 0) return null
    score += 1
    if (index === previous + 1) score += 4
    if (index === 0 || /\W/.test(haystack.charAt(index - 1))) score += 8
    previous = index
    from = index + 1
  }
  return score
}

/**
 * Where `query`'s characters land in `text`, as a list highlights them (Linear's command menu): each one at the next
 * word start that has it, else its next occurrence; empty when `text` does not hold them all in order.
 */
export const fuzzyMatches = (query: string, text: string): ReadonlyArray<number> => {
  const needle = query.trim().toLowerCase().replace(/\s+/gu, '')
  const haystack = text.toLowerCase()
  const found: Array<number> = []
  let from = 0
  for (const character of needle) {
    let index = haystack.indexOf(character, from)
    if (index < 0) return []
    const previous = found.at(-1)
    if (previous === undefined || index !== previous + 1) {
      for (let start = index; start >= 0; start = haystack.indexOf(character, start + 1)) {
        if (start === 0 || /\W/u.test(haystack.charAt(start - 1))) {
          index = start
          break
        }
      }
    }
    found.push(index)
    from = index + 1
  }
  return found
}

/**
 * The items whose text fuzzy-matches `query`, best match first; the input order holds for an empty query. Of two equal
 * matches, the one whose `labelOf` text holds the query leads: "fleet" puts "Open Fleet" above a row whose keywords alone
 * say fleet.
 */
export const fuzzyRank = <Item>(
  items: ReadonlyArray<Item>,
  query: string,
  textOf: (item: Item) => string,
  labelOf?: (item: Item) => string,
): ReadonlyArray<Item> => {
  const needle = query.trim()
  if (needle === '') return items
  return items
    .flatMap((item, index) => {
      const score = scoreOf(needle, textOf(item))
      if (score === null) return []
      const labelMiss = labelOf === undefined || scoreOf(needle, labelOf(item)) !== null ? 0 : 1
      return [{ item, index, score, labelMiss }]
    })
    .sort((left, right) => right.score - left.score || left.labelMiss - right.labelMiss || left.index - right.index)
    .map(entry => entry.item)
}
