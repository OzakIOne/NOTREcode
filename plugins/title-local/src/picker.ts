/**
 * Picks one title among the model's beam titles with four cheap checks; no model. A port of `picker.py` in the
 * notre-title repository, which the owner chose with the model (orchestrator, mail f93f6682): the judge scored the
 * picked titles, so any change here changes the measured quality.
 *
 * A candidate passes when (1) its language, where it can be told, is the message's, (2) it holds no unknown piece (`⁇`)
 * once each broken word is replaced by the matching word of the message, (3) it says no word twice and (4) it fits in
 * {@link titleLimit} characters, so it is not cut mid-word. The first passing candidate wins; with none, the first
 * candidate cut at the limit.
 */

/** Characters a title may hold, counted as code points like the Python original. */
export const titleLimit = 60

/** What the tokenizer writes for a piece it has no entry for. */
const unknownPiece = '⁇'

/** Only words that tell one language from the others: `de`, `a`, `en`, `in`, `e`, `o`, `la`, `un` are left out. */
const stopWords = {
  en: 'the and of to for with is from not when how what why which it by at this that',
  fr: 'le les des du et pour sur dans une est pas avec qui quand comment au aux ne ce',
  de: 'der die das und für mit ist nicht ein eine den dem von auf wie im zu',
  es: 'el los las y con una es del por cómo se al',
  it: 'il gli per con una è non della di che come nel',
  pt: 'os com em uma é não do da como no na',
  nl: 'het een van op niet naar voor met dat bij te',
} as const
type Language = keyof typeof stopWords
// SAFETY: Object.keys of a literal object declared `as const` returns exactly its keys.
const languages = Object.keys(stopWords) as ReadonlyArray<Language>
const stopSets = new Map(languages.map(language => [language, new Set(stopWords[language].split(' '))]))
const anyStop = new Set(languages.flatMap(language => stopWords[language].split(' ')))

/** Python's `[^\W\d_]+`: letters, and numerals that are not decimal digits, with one inner apostrophe. */
const wordPattern = /[\p{L}\p{Nl}\p{No}]+(?:['’][\p{L}\p{Nl}\p{No}]+)?/gu

const codePoints = (text: string): ReadonlyArray<string> => Array.from(text)

const wordsOf = (text: string): ReadonlyArray<string> => text.toLowerCase().match(wordPattern) ?? []

const scoresOf = (text: string): ReadonlyMap<Language, number> => {
  const words = wordsOf(text)
  return new Map(languages.map(language => [language, words.filter(word => stopSets.get(language)?.has(word) === true).length]))
}

/** The first language with the highest score, in declaration order, like Python's `max(d, key=d.get)`. */
const bestOf = (scores: ReadonlyMap<Language, number>): Language =>
  languages.reduce((best, language) => ((scores.get(language) ?? 0) > (scores.get(best) ?? 0) ? language : best))

/** The language with the most stop words, or undefined when no language leads. */
const languageOf = (text: string): Language | undefined => {
  const scores = scoresOf(text)
  const [first = 0, second = 0] = [...scores.values()].sort((a, b) => b - a)
  return first === 0 || first === second ? undefined : bestOf(scores)
}

/** False only when the title clearly reads as another language than the message. */
const sameLanguage = (title: string, message: string): boolean => {
  const language = languageOf(message)
  if (language === undefined) return true
  const scores = scoresOf(title)
  const best = bestOf(scores)
  const bestScore = scores.get(best) ?? 0
  return !(best !== language && bestScore >= 2 && bestScore > (scores.get(language) ?? 0))
}

/** Only syntax characters may be escaped under the `u` flag. */
const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')

const punctuation = new Set(['.', ',', ';', ':', '!', '?', '(', ')', '"'])
/** Python's `str.strip('.,;:!?()"')`. */
const stripPunctuation = (word: string): string => {
  const points = codePoints(word)
  let start = 0
  let end = points.length
  while (start < end && punctuation.has(points[start] ?? '')) start++
  while (end > start && punctuation.has(points[end - 1] ?? '')) end--
  return points.slice(start, end).join('')
}

const isUpper = (character: string) => character !== character.toLowerCase() && character === character.toUpperCase()

/** Replaces each word holding `⁇` by the message word it matches, when exactly one word fits. */
const repair = (title: string, message: string): string => {
  const fix = (token: string): string => {
    if (!token.includes(unknownPiece)) return token
    const parts = token.replaceAll(' ', '').split(unknownPiece).map(escapeRegExp)
    const pattern = new RegExp(`^${parts.join('.{1,2}')}$`, 'iu')
    const hits = new Set((message.match(/\S+/gu) ?? []).map(stripPunctuation).filter(word => pattern.test(word)))
    if (hits.size !== 1) return token
    const [word = token] = hits
    const [first = ''] = codePoints(token)
    return isUpper(first) ? `${codePoints(word)[0]?.toUpperCase() ?? ''}${codePoints(word).slice(1).join('')}` : word
  }
  // The tokenizer writes `n ⁇ o` with spaces around the unknown piece: glue it to its word first.
  const glued = title.replace(new RegExp(`(\\S*)\\s?${unknownPiece}\\s?(\\S*)`, 'gu'), (_, before: string, after: string) => `${before}${unknownPiece}${after}`)
  return glued
    .split(/\s+/u)
    .filter(token => token !== '')
    .map(fix)
    .join(' ')
}

/** True when a word of three letters or more, not a stop word, comes twice. */
const repeats = (title: string): boolean => {
  const seen = new Set<string>()
  for (const word of wordsOf(title)) {
    if (codePoints(word).length < 3 || anyStop.has(word)) continue
    if (seen.has(word)) return true
    seen.add(word)
  }
  return false
}

/** The four checks, each true when passed, for a title already repaired. */
export const titleChecks = (title: string, message: string) => ({
  language: sameLanguage(title, message),
  known: !title.includes(unknownPiece),
  noRepeat: !repeats(title),
  whole: codePoints(title).length <= titleLimit,
})

export interface Picked {
  readonly title: string
  /** False when no candidate passed and the first one was cut at the limit. */
  readonly passed: boolean
}

/** The first candidate that passes every check, repaired; else the first one cut at the limit. */
export const pickTitle = (candidates: ReadonlyArray<string>, message: string): Picked => {
  for (const candidate of candidates) {
    const title = repair(candidate.trim(), message)
    if (Object.values(titleChecks(title, message)).every(Boolean)) return { title, passed: true }
  }
  return {
    title: codePoints((candidates[0] ?? '').trim())
      .slice(0, titleLimit)
      .join(''),
    passed: false,
  }
}
