/**
 * Recognises the words of an unsent message that name something the page already knows: a file, a thread, a part of the
 * app being built, or a style value ("24px padding"). Rules over a list of names in memory: it makes no request and calls
 * no model, so it may run on every letter.
 *
 * A wrong guess costs more than a missed one, so every rule asks for more than one everyday word. The rules were tuned on
 * the drafts in `test/fixtures/draft-names`, and `test/draft-names.test.ts` holds their precision.
 */
import { Mentions } from '@notrecode/runtime-contracts/mention-tokens'

export type ThingKind = 'part' | 'thread' | 'file'

/** Something a draft can name: `id` is the target of its reference, `label` its name as a person reads it. */
interface NamedThing {
  readonly kind: ThingKind
  readonly id: string
  readonly label: string
}

/** The names a draft is read against. A part may stand `inside` another, which offers it as a nearby choice. */
export interface DraftCatalogue {
  readonly parts: ReadonlyArray<{ readonly id: string; readonly label: string; readonly inside?: string }>
  readonly threads: ReadonlyArray<{ readonly id: string; readonly label: string }>
  /** Paths from the project's root. */
  readonly files: ReadonlyArray<string>
}

/** Words that name a thing: `options` holds the best guess first, four at most; `sure` needs no question. */
export interface ThingMark {
  readonly kind: ThingKind
  readonly start: number
  readonly end: number
  readonly options: ReadonlyArray<NamedThing>
  readonly sure: boolean
}

/** Words that set a style value: the property and one number, or one per side. */
interface ValueMark {
  readonly kind: 'value'
  readonly start: number
  readonly end: number
  readonly property: string
  readonly numbers: ReadonlyArray<number>
}

export type DraftMark = ThingMark | ValueMark

interface Token {
  readonly raw: string
  readonly word: string
  readonly start: number
  readonly end: number
}

interface Named extends NamedThing {
  readonly words: ReadonlyArray<string>
  readonly inside?: string
}

interface Hit {
  readonly thing: Named
  readonly score: number
}

interface Found {
  readonly mark: DraftMark
  readonly score: number
}

/** A run of neighbouring words; `body` leaves out the small joining ones. */
interface Run {
  readonly start: number
  readonly end: number
  readonly before: string | undefined
  readonly body: ReadonlyArray<Token>
}

const mostOptions = 4
/** What NOTREcode asks by itself in one message. A person who presses may be asked about every name. */
const mostQuestions = 2
const longestRun = 5
/** Half-typed words are looked up too, so what is kept of a long draft has an end. */
const mostKeptWords = 2000

/** Words people swap for each other when they name a part. Short on purpose: each entry is a chance to be wrong. */
const swaps: ReadonlyArray<ReadonlyArray<string>> = [
  ['panel', 'pane', 'inspector'],
  ['sidebar', 'nav', 'rail', 'panel'],
  ['dialog', 'modal', 'popup'],
  ['menu', 'dropdown', 'picker', 'chooser', 'selector', 'switcher'],
  ['button', 'btn'],
  ['box', 'field', 'bar', 'input'],
  ['row', 'line'],
  ['section', 'panel'],
  ['left', 'side'],
  ['right', 'side'],
  ['properties', 'props'],
  ['checkout', 'pay', 'buy'],
  ['postgres', 'pg'],
  ['colour', 'color'],
  ['email', 'mail'],
  ['faster', 'speedup'],
  ['table', 'grid'],
  ['card', 'tile'],
]

const joining = new Set(['of', 'on', 'the', 'for', 'by', 'to', 'about', 'in', 'a'])

/** Title words that are also everyday words: they support a match and never carry one. */
const everyday = new Set(
  'test team move round page fast faster dark mode fail failed failing retry total per check plan search state table list log date index state server main'.split(
    ' ',
  ),
)

/** One word that names a whole part, and only after "the", "our", "this" or "top". `header` is out: a table has one too. */
const oneWordParts: ReadonlyMap<string, string> = new Map([
  ['navbar', 'top bar'],
  ['topbar', 'top bar'],
])
const pointsAtPart = /^(the|our|thi|top)$/u

const threadWord = /^(thread|threads|chat|session|convo|conversation|discussion)$/u
/** A draft that looks back at earlier work, which lets two title words name a thread instead of three. */
const looksBack =
  /\b(we (did|decided?|left|stopped|had|made|talked)|did (we|u|you) (ever|decide|stop|find|finish)|last (week|month|time|night)|yesterday|(this|from) (morning|yesterday|last)|pick (it |this )?up|go(ing)? back|continue|resume|reopen|carry on|where did we|whats? left on|(the|that) (thread|chat|session|convo|conversation|discussion)|is the \w+ \w+ done)\b/iu

const properties = 'padding|margin|gap|radius|corner radius|border radius|font size|text size'
const numberFirst = new RegExp(`\\b(?<numbers>\\d{1,3}(?: \\d{1,3}){0,3})\\s?(?:px|rem)?\\s+(?:of\\s+)?(?<property>${properties})\\b`, 'giu')
const propertyFirst = new RegExp(
  `\\b(?<property>${properties})\\s+(?:(?:should|must|needs to) be|to|of|at|is|=)?\\s*(?<numbers>\\d{1,3})(?:\\s?(?:px|rem))?\\b`,
  'giu',
)

/** A name nobody types by accident. A project may hold files called `main` or `line`: those need the word file beside them. */
const writtenAsFile = /[-_./]|^(readme|makefile|dockerfile|justfile)$/iu
/** "my log file" is the person's own, not one of the project's. */
const ownFile = /^(a|an|my|your|his|her|their|some|any)$/u

/** A path or file name with all that belongs to it: `./` in front, or the dot of `.gitignore`, but no dots of an ellipsis. */
const writtenPath = /(?:(?:\.{1,2}|~)?\/)*(?:(?<!\.)\.)?[\p{L}\p{N}_][\p{L}\p{N}_./-]*[\p{L}\p{N}_]/gu

/** Code, quotes and links are the person's own exact words: never read. */
const exactWords = /```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]*`|"[^"\n]*"|https?:\/\/\S+|^>.*$/gmu

/** A piece of a draft no name reaches across: up to a comma, a line break or the end of a sentence, never inside `totals.ts`. */
const clause = /(?:[^.,;:!?\n()]|\.(?!\s|$))+/gu

/** A word without its ending, so "webhooks" and "webhook" are one word. */
const stem = (raw: string): string => {
  let word = raw.toLowerCase().replace(/['’]s$/u, '')
  if (word.length > 5 && word.endsWith('ing')) word = word.slice(0, -3)
  else if (word.length > 5 && word.endsWith('ies')) word = `${word.slice(0, -3)}y`
  else if (word.length > 4 && word.endsWith('ed')) word = word.slice(0, -2)
  else if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1)
  return word.length > 4 && word.endsWith('e') ? word.slice(0, -1) : word.replace(/(.)\1$/u, '$1')
}

const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word !== '')
    .map(stem)

const swapGroups: ReadonlyMap<string, ReadonlySet<number>> = (() => {
  const groups = new Map<string, Set<number>>()
  swaps.forEach((words, group) => {
    for (const word of words) groups.set(stem(word), (groups.get(stem(word)) ?? new Set()).add(group))
  })
  return groups
})()

/** "sidebar" is typed as one word and named as two. */
const split = (words: ReadonlyArray<string>): ReadonlyArray<string> => words.flatMap(word => (word === 'sidebar' ? ['side', 'bar'] : [word]))

/** Whether two long words differ by one typo: a letter wrong, missing, extra, or two swapped. */
const oneTypo = (left: string, right: string): boolean => {
  if (Math.abs(left.length - right.length) > 1 || Math.min(left.length, right.length) < 6 || left[0] !== right[0]) return false
  let same = 0
  while (same < left.length && left[same] === right[same]) same++
  const a = left.slice(same)
  const b = right.slice(same)
  return a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2))
}

/** How well a typed word is a name's word: 1 the word itself, 0.8 a swap, 0.7 one typo, 0 not it. */
const fit = (typed: string, name: string): number => {
  if (typed === name) return 1
  const groups = swapGroups.get(name)
  if (groups !== undefined && [...(swapGroups.get(typed) ?? [])].some(group => groups.has(group))) return 0.8
  return oneTypo(typed, name) ? 0.7 : 0
}

/** Every typed word against the name's words, each used once: how much of the name was said, and how exactly. */
const partFit = (typed: ReadonlyArray<string>, name: ReadonlyArray<string>): number => {
  if (typed.length < 2 || typed.length > name.length) return 0
  const left = [...name]
  let sum = 0
  for (const word of typed) {
    const fits = left.map(candidate => fit(word, candidate))
    const best = Math.max(...fits)
    if (best === 0) return 0
    sum += best
    left.splice(fits.indexOf(best), 1)
  }
  // Two swapped words are a guess about a guess: one word must be the name's own.
  const own = typed.some(word => name.some(candidate => word === candidate || oneTypo(word, candidate)))
  return own ? sum / typed.length + typed.length / name.length : 0
}

const add = <Key, Value>(map: Map<Key, Array<Value>>, key: Key, value: Value) => {
  const held = map.get(key)
  if (held === undefined) map.set(key, [value])
  else held.push(value)
}

const byScore = (left: { readonly score: number }, right: { readonly score: number }) => right.score - left.score

const plain = ({ kind, id, label }: Named): NamedThing => ({ kind, id, label })

/** Names found by a word they hold, so a run of typed words is compared with the few names it can mean and not with all. */
class ByWord {
  private readonly holding = new Map<string, Array<Named>>()
  /** What a typed word fits, kept because the same words are read again at every letter. */
  private readonly kept = new Map<string, ReadonlySet<Named>>()

  put(thing: Named, words: ReadonlyArray<string>) {
    for (const word of new Set(words)) add(this.holding, word, thing)
  }

  /** The names every one of these words fits. */
  fitting(words: ReadonlyArray<string>): ReadonlyArray<Named> {
    const [fewest, ...others] = words.map(word => this.one(word)).toSorted((a, b) => a.size - b.size)
    return fewest === undefined ? [] : [...fewest].filter(thing => others.every(things => things.has(thing)))
  }

  private one(word: string): ReadonlySet<Named> {
    const kept = this.kept.get(word)
    if (kept !== undefined) return kept
    const things = new Set([...this.holding].flatMap(([held, named]) => (fit(word, held) > 0 ? named : [])))
    if (this.kept.size >= mostKeptWords) this.kept.clear()
    this.kept.set(word, things)
    return things
  }
}

/**
 * The names of one project, ready to be looked up. Build it once per list of names: a letter typed then costs the words of
 * the draft, not the size of the project.
 */
export class DraftNames {
  private readonly parts: ReadonlyArray<Named>
  /** Files by lower-case path, by name, and by bare name when that is no everyday word (`export-csv`). */
  private readonly files = new Map<string, Array<Named>>()
  /** Files by the words of their bare name, for "the export csv file". */
  private readonly filesByWords = new Map<string, Array<Named>>()
  /** What the last reading found in each clause: a letter typed changes one of them, so only that one is read again. */
  private clauses: ReadonlyMap<string, ReadonlyArray<Found>> = new Map()
  private readonly partsByWord = new ByWord()
  private readonly rankedThreads = new Map<string, ReadonlyArray<Found>>()
  private threadsByWord = new ByWord()

  constructor(catalogue: DraftCatalogue) {
    this.parts = catalogue.parts.map(part => ({ kind: 'part', ...part, words: wordsOf(part.label) }))
    for (const part of this.parts) this.partsByWord.put(part, [...part.words, ...split(part.words)])
    this.addFiles(catalogue.files)
    this.setThreads(catalogue.threads)
  }

  /** A new page of titles or a rename leaves the expensive file index alone. */
  setThreads(threads: DraftCatalogue['threads']) {
    this.rankedThreads.clear()
    this.threadsByWord = new ByWord()
    this.clauses = new Map()
    for (const { id, label } of threads) {
      const words = wordsOf(label).filter(word => !joining.has(word))
      this.threadsByWord.put({ kind: 'thread', id, label, words }, words)
    }
  }

  /** More files, for a list too long to take in at once without holding up the page: a thousand at a time is one short task. */
  addFiles(paths: ReadonlyArray<string>) {
    for (const path of paths) {
      const label = path.slice(path.lastIndexOf('/') + 1)
      const bare = label.slice(0, Math.max(0, label.lastIndexOf('.')))
      const words = wordsOf(bare)
      const file: Named = { kind: 'file', id: path, label, words }
      const names = new Set([path, label, bare].filter(name => writtenAsFile.test(name)).map(name => name.toLowerCase()))
      for (const name of names) add(this.files, name, file)
      if (words.length > 0) add(this.filesByWords, words.toSorted().join(' '), file)
    }
    this.clauses = new Map()
  }

  /** The marks of a draft in reading order: none overlap, and at most `questions` of them ask one. */
  read(text: string, questions = mostQuestions): ReadonlyArray<DraftMark> {
    const visible = DraftNames.visible(text)
    const back = looksBack.test(text)
    const clauses = new Map<string, ReadonlyArray<Found>>()
    const found = Array.from(visible.matchAll(clause)).flatMap(({ 0: words, index }) => {
      const key = `${back ? 'back' : 'plain'}:${words}`
      const read = clauses.get(key) ?? this.clauses.get(key) ?? this.readClause(words, back)
      clauses.set(key, read)
      return read.map(({ mark, score }) => ({ mark: { ...mark, start: mark.start + index, end: mark.end + index }, score }))
    })
    this.clauses = clauses
    return DraftNames.chosen(found, questions)
  }

  /** The draft with everything that is never read turned into line breaks, so every other word keeps its place. */
  private static visible(text: string): string {
    const shown = text.replace(exactWords, words => '\n'.repeat(words.length))
    let from = 0
    let visible = ''
    for (const { start, end } of Mentions.spans(shown)) {
      visible += shown.slice(from, start) + '\n'.repeat(end - start)
      from = end
    }
    return visible + shown.slice(from)
  }

  private readClause(text: string, back: boolean): ReadonlyArray<Found> {
    const tokens = Array.from(text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu), match => ({
      raw: match[0],
      word: stem(match[0]),
      start: match.index,
      end: match.index + match[0].length,
    }))
    return [
      ...this.exactFiles(text),
      ...this.saidFiles(tokens),
      ...DraftNames.values(text),
      ...DraftNames.runs(text, tokens).flatMap(run => [...this.partsIn(run), ...this.threadsIn(run, back)]),
    ]
  }

  /** Surest first, then longest; what overlaps a surer mark is dropped, and so is a question over the limit. */
  private static chosen(found: ReadonlyArray<Found>, most: number): ReadonlyArray<DraftMark> {
    const kept: Array<DraftMark> = []
    let questions = 0
    for (const { mark } of found.toSorted((a, b) => byScore(a, b) || b.mark.end - b.mark.start - (a.mark.end - a.mark.start))) {
      if (kept.some(other => mark.start < other.end && mark.end > other.start)) continue
      const asks = mark.kind !== 'value' && !mark.sure
      if (asks && questions >= most) continue
      if (asks) questions++
      kept.push(mark)
    }
    return kept.toSorted((a, b) => a.start - b.start)
  }

  /** A path or file name as written. One file of that name needs no question; several do. */
  private exactFiles(text: string): ReadonlyArray<Found> {
    return Array.from(text.matchAll(writtenPath)).flatMap(match => {
      const files = this.files.get(match[0].replace(/^(?:\.\/)+/u, '').toLowerCase())
      if (files === undefined) return []
      const mark = DraftNames.thingMark('file', { start: match.index, end: match.index + match[0].length }, files, files.length === 1)
      return [{ mark, score: 3 + match[0].length / 100 }]
    })
  }

  /** "the schema file": a bare name counts only beside the word file. */
  private saidFiles(tokens: ReadonlyArray<Token>): ReadonlyArray<Found> {
    return tokens.flatMap((token, at) => {
      if (token.word !== stem('file')) return []
      for (let length = Math.min(3, at); length > 0; length--) {
        const name = tokens.slice(at - length, at)
        const files = this.filesByWords.get(
          name
            .map(({ word }) => word)
            .toSorted()
            .join(' '),
        )
        const start = name[0]?.start
        if (ownFile.test(tokens[at - length - 1]?.raw.toLowerCase() ?? '')) continue
        if (files !== undefined && start !== undefined) return [{ mark: DraftNames.thingMark('file', { start, end: token.end }, files), score: 2.4 }]
      }
      return []
    })
  }

  /** "24px padding", "padding to 24", "8 16 8 16 margin". */
  private static values(text: string): ReadonlyArray<Found> {
    return [numberFirst, propertyFirst].flatMap(pattern =>
      Array.from(text.matchAll(pattern), match => {
        const name = (match.groups?.property ?? '').toLowerCase()
        const property = name.includes('radius') ? 'radius' : name.includes('size') ? 'font-size' : name
        const numbers = (match.groups?.numbers ?? '').split(' ').map(Number)
        return { mark: { kind: 'value', start: match.index, end: match.index + match[0].length, property, numbers } as const, score: 3 }
      }),
    )
  }

  /** Runs of up to five words of one clause that neither start nor end on a joining word. */
  private static runs(text: string, tokens: ReadonlyArray<Token>): ReadonlyArray<Run> {
    return tokens.flatMap((first, at) => {
      if (joining.has(first.word)) return []
      const runs: Array<Run> = []
      for (const [offset, last] of tokens.slice(at, at + longestRun).entries()) {
        if (/\./u.test(text.slice(first.start, last.end))) break
        if (joining.has(last.word)) continue
        const body = tokens.slice(at, at + offset + 1).filter(token => !joining.has(token.word))
        runs.push({ start: first.start, end: last.end, before: tokens[at - 1]?.word, body })
      }
      return runs
    })
  }

  private partsIn(run: Run): ReadonlyArray<Found> {
    const typed = run.body.map(token => token.word)
    const whole = typed.length === 1 && pointsAtPart.test(run.before ?? '') ? oneWordParts.get(typed[0] ?? '') : undefined
    if (typed.length < 2 && whole === undefined) return []
    const possible = whole === undefined ? new Set([...this.partsByWord.fitting(typed), ...this.partsByWord.fitting(split(typed))]) : this.parts
    const hits: Array<Hit> = []
    for (const part of possible) {
      const said = Math.max(partFit(typed, part.words), partFit(split(typed), split(part.words)))
      const score = whole === undefined ? said : part.label.toLowerCase() === whole ? 1.6 : 0
      if (score > 0) hits.push({ thing: part, score })
    }
    const [top, ...others] = hits.toSorted(byScore)
    if (top === undefined) return []
    const close = others.filter(hit => top.score - hit.score < 0.45).map(hit => hit.thing)
    const within = this.parts.filter(part => part.inside === top.thing.id && !close.includes(part))
    return [{ mark: DraftNames.thingMark('part', run, [top.thing, ...close, ...within]), score: top.score + run.body.length / 10 }]
  }

  /**
   * A thread needs its title words and a reason to think of a thread: the word itself ("the webhooks thread"), a draft
   * that looks back with two of them, or the whole title in three or more.
   */
  private threadsIn(run: Run, back: boolean): ReadonlyArray<Found> {
    const named = threadWord.test(run.body.at(-1)?.raw.toLowerCase() ?? '')
    const typed = named ? run.body.slice(0, -1) : run.body
    if (typed.length < (named ? 1 : back ? 2 : 3)) return []
    // Cache the ranked words independently of clause edits and offsets. A title update invalidates them.
    if (named && typed.length === 1 && everyday.has(typed[0]?.raw.toLowerCase() ?? '')) return []
    const key = JSON.stringify([named, back, typed.map(token => token.word)])
    let matches = this.rankedThreads.get(key)
    if (!matches) {
      matches = this.rankThreads(run, typed, named, back)
      if (this.rankedThreads.size >= mostKeptWords) this.rankedThreads.clear()
      this.rankedThreads.set(key, matches)
    }
    return matches.map(({ mark, score }) => ({ mark: { ...mark, start: run.start, end: run.end }, score }))
  }

  private rankThreads(run: Run, typed: ReadonlyArray<Token>, named: boolean, back: boolean): ReadonlyArray<Found> {
    const hits: Array<Hit> = []
    for (const thread of this.threadsByWord.fitting(typed.map(token => token.word))) {
      const left = [...thread.words]
      let sum = 0
      for (const { word } of typed) {
        const at = left.findIndex(candidate => fit(word, candidate) > 0)
        if (at < 0) break
        sum += fit(word, left[at] ?? '')
        left.splice(at, 1)
      }
      if (left.length !== thread.words.length - typed.length) continue
      if (named || back || left.length === 0) {
        const hit = { thing: thread, score: sum / typed.length + typed.length / thread.words.length + (named ? 0.6 : 0) }
        const at = hits.findIndex(other => other.score < hit.score)
        if (at >= 0) hits.splice(at, 0, hit)
        else if (hits.length < mostOptions) hits.push(hit)
        if (hits.length > mostOptions) hits.pop()
      }
    }
    const [top, next, ...rest] = hits
    if (top === undefined) return []
    // Two titles the words fit equally well are a question only when the draft says "thread".
    if (next !== undefined && !named && top.score - next.score <= 0.05) return []
    const things = [top, ...(next === undefined ? [] : [next]), ...rest].map(hit => hit.thing)
    return [{ mark: DraftNames.thingMark('thread', run, things), score: top.score + typed.length / 10 }]
  }

  private static thingMark(kind: ThingKind, at: { readonly start: number; readonly end: number }, things: ReadonlyArray<Named>, sure = false): ThingMark {
    return { kind, start: at.start, end: at.end, options: things.slice(0, mostOptions).map(plain), sure }
  }
}
