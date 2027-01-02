import { Match, Schema } from 'effect'

/**
 * The one message formatter: the strict subset of ICU MessageFormat 1 the catalogue accepts, `{name}`, `{n, number}`,
 * `{n, plural, …}` with `#`, `{v, select, …}`, tag pairs and nesting of them (`plans/work/i18n.md`). A page, a plugin
 * loaded after start and a server read the same source the same way, so a text is written once and one code path renders
 * it. It depends on nothing but the schema library, so every runtime we ship can load it.
 *
 * The subset stays small on purpose: what it refuses tells the author the next step at registration, and the day refusals
 * grow common the way out is a real ICU library, never a parser we keep growing.
 */

/** Why a source was refused, as a code: a check compares this, the wording of `message` and `hint` may change. */
export const MessageRefusal = Schema.Literals([
  'invalid-selector',
  'missing-comma',
  'missing-name',
  'missing-other',
  'unbalanced-brace',
  'unbalanced-tag',
  'unsupported-style',
  'unsupported-type',
])
export type MessageRefusal = typeof MessageRefusal.Type

/**
 * A message outside the subset. `message` says what was found, `hint` the next step in the author's words and `at` the
 * character it starts at. Registration throws it, so a plugin that writes a text hears about it at boot, before a person
 * reads wrong words.
 */
export class MessageSyntaxError extends Schema.TaggedError<MessageSyntaxError>()('MessageSyntaxError', {
  reason: MessageRefusal,
  message: Schema.String,
  hint: Schema.String,
  at: Schema.Number,
}) {}

/** One parsed piece of a message: literal text, a placeholder, a branch list, or a tag whose content is itself a message. */
export type MessageNode =
  | { readonly _tag: 'Text'; readonly value: string }
  | { readonly _tag: 'Argument'; readonly name: string }
  | { readonly _tag: 'Number'; readonly name: string }
  | {
      readonly _tag: 'Plural'
      readonly name: string
      /** The `=N` cases, which win over the category `Intl.PluralRules` picks. */
      readonly exact: ReadonlyMap<number, ReadonlyArray<MessageNode>>
      readonly cases: ReadonlyMap<string, ReadonlyArray<MessageNode>>
    }
  | { readonly _tag: 'Select'; readonly name: string; readonly cases: ReadonlyMap<string, ReadonlyArray<MessageNode>> }
  | { readonly _tag: 'Tag'; readonly tag: string; readonly children: ReadonlyArray<MessageNode> }
  /** `#`: the enclosing plural's count, in the reader's number format. */
  | { readonly _tag: 'Pound' }

/** A parsed message: its English source (kept, so a refusal or a log can quote it) and what it says. */
export interface ParsedMessage {
  readonly source: string
  readonly nodes: ReadonlyArray<MessageNode>
}

/** A parameter's value: text already in the reader's language, or the number a `number` or `plural` formats. */
export type MessageParam = string | number
export type MessageParams = Readonly<Record<string, MessageParam>>

/**
 * What a surface draws: literal text, or a tag pair it renders itself (`<link>settings</link>`). A tag's children are
 * parts too, so a tag inside a plural branch needs no second shape.
 */
export type MessagePart =
  | { readonly _tag: 'Text'; readonly value: string }
  | { readonly _tag: 'Tag'; readonly tag: string; readonly children: ReadonlyArray<MessagePart> }

export interface MessageFormatInput {
  readonly message: ParsedMessage
  readonly language: string
  readonly params: MessageParams
}

/** One ASCII apostrophe written where a placeholder begins, and what to write instead. */
export interface ApostropheIssue {
  readonly at: number
  readonly message: string
  readonly hint: string
}

export class MessageFormat {
  /**
   * The parsed message, or the one refusal that stopped it. It throws rather than returning a result because its only
   * caller is registration, where the author is the reader and the next step is the whole answer.
   */
  static readonly parse = (source: string): ParsedMessage => {
    const scan: Scan = { source, at: 0, stop: null }
    const nodes = parseSource(scan, root, false)
    if (scan.stop !== null) throw scan.stop
    return { source, nodes }
  }

  /** The message as the surface draws it, in the reader's language. */
  static readonly format = (input: MessageFormatInput): ReadonlyArray<MessagePart> =>
    formatNodes(input.message.nodes, { language: input.language, params: input.params, pound: null })

  /** The message as one string, where a tag cannot be drawn (a log, a CLI row, a model's answer): a tag keeps its text. */
  static readonly text = (parts: ReadonlyArray<MessagePart>): string => plainText(parts)

  /**
   * Every ASCII `'` written right before a placeholder (`texts check` refuses them). ICU reads that apostrophe as a
   * quote, so French `l'{tool}` prints `l{tool}` instead of `l'outil`: the typographic `’` is what a catalogue writes.
   */
  static readonly apostrophes = (source: string): ReadonlyArray<ApostropheIssue> => apostropheIssues(source)
}

/* ------------------------------------------------ the parser ------------------------------------------------ */

/** Where a run of nodes ends: `}` for a branch, `</tag>` for a tag's content, `null` at the top. */
interface Enclosure {
  readonly close: string | null
  readonly at: number
}

const root: Enclosure = { close: null, at: 0 }

/**
 * The scanner's place and its first refusal. One mutable cursor instead of a result at every step: the first refusal wins
 * and every later step returns, so an author fixes one thing at a time.
 */
interface Scan {
  readonly source: string
  at: number
  stop: MessageSyntaxError | null
}

const refuse = (scan: Scan, reason: MessageRefusal, at: number, message: string, hint: string): void => {
  scan.stop ??= new MessageSyntaxError({ reason, message, hint, at })
}

/** The characters up to one of `stops`, which is not consumed. */
const until = (scan: Scan, stops: string): string => {
  const from = scan.at
  while (scan.at < scan.source.length && !stops.includes(scan.source[scan.at] ?? '')) scan.at += 1
  return scan.source.slice(from, scan.at)
}

const skipSpace = (scan: Scan): void => {
  while (scan.at < scan.source.length && (scan.source[scan.at] ?? '').trim() === '') scan.at += 1
}

/** Adjacent literal text is one node: a surface draws a sentence's runs as one piece, not one per placeholder. */
const appendText = (nodes: Array<MessageNode>, value: string): void => {
  if (value === '') return
  const last = nodes[nodes.length - 1]
  if (last?._tag === 'Text') nodes[nodes.length - 1] = { _tag: 'Text', value: `${last.value}${value}` }
  else nodes.push({ _tag: 'Text', value })
}

/** The literal characters ICU's `'` quotes in front of; `#` is one of them, but only inside a plural. */
const quotable = new Set(['{', '}', '<', '>'])

/**
 * The apostrophe rule as `intl-messageformat` reads it: `''` is one apostrophe the reader sees, a `'` directly before
 * syntax quotes it (`'{'` prints `{`) up to the next `'` or the end of the text, and any other `'` is a literal
 * apostrophe (`it's`). `#` is syntax only where it stands for a count, so only there does it need quoting.
 */
const apostrophe = (scan: Scan, inPlural: boolean): string => {
  const next = scan.source[scan.at + 1]
  if (next === "'") {
    scan.at += 2
    return "'"
  }
  if (next === undefined || !(quotable.has(next) || (inPlural && next === '#'))) {
    scan.at += 1
    return "'"
  }
  const close = scan.source.indexOf("'", scan.at + 1)
  const quoted = scan.source.slice(scan.at + 1, close === -1 ? scan.source.length : close)
  scan.at = close === -1 ? scan.source.length : close + 1
  return quoted
}

/** `<name>` or `</name>` when this `<` starts one; anything else (`a < b`, `<br/>`) is text the reader sees. */
const tagAt = (scan: Scan): { readonly tag: string; readonly close: boolean; readonly length: number } | null => {
  const match = /^<(\/?)([A-Za-z][\w-]*)>/u.exec(scan.source.slice(scan.at))
  if (match === null) return null
  const [whole = '', slash = '', tag = ''] = match
  return { tag, close: slash === '/', length: whole.length }
}

/** The source ended inside something: the author lost a `}` or a closing tag. */
const closeAtEnd = (scan: Scan, enclosure: Enclosure): void => {
  if (enclosure.close === null) return
  if (enclosure.close === '}') {
    refuse(scan, 'unbalanced-brace', enclosure.at, 'A `{` is never closed.', "Close it with `}`, or write `'{'` when a brace is what the reader sees.")
    return
  }
  refuse(
    scan,
    'unbalanced-tag',
    enclosure.at,
    `\`${enclosure.close}\` never arrives: the tag opened here has no end.`,
    `Close it with \`${enclosure.close}\`, or write \`'<\` to print a less-than sign.`,
  )
}

/** A run of plain characters, up to the next thing that means something (`{`, `}`, `<`, `'`, and `#` inside a plural). */
const literal = (scan: Scan, inPlural: boolean): string => {
  const from = scan.at
  while (scan.at < scan.source.length && !special(scan.source[scan.at], inPlural)) scan.at += 1
  return scan.source.slice(from, scan.at)
}

const special = (character: string | undefined, inPlural: boolean): boolean =>
  character === undefined || character === "'" || character === '{' || character === '}' || character === '<' || (inPlural && character === '#')

/**
 * The nodes until `enclosure.close`, which is consumed. `inPlural` says whether `#` stands for the enclosing plural's
 * count: ICU keeps that true inside a `select` nested in a plural branch, so the flag travels through `select`.
 */
const parseSource = (scan: Scan, enclosure: Enclosure, inPlural: boolean): ReadonlyArray<MessageNode> => {
  const nodes: Array<MessageNode> = []
  while (scan.stop === null) {
    if (scan.at >= scan.source.length) {
      closeAtEnd(scan, enclosure)
      return nodes
    }
    const character = scan.source[scan.at]
    if (character === "'") {
      appendText(nodes, apostrophe(scan, inPlural))
      continue
    }
    if (character === '{') {
      const node = argument(scan, inPlural)
      if (node !== null) nodes.push(node)
      continue
    }
    if (character === '}') {
      if (enclosure.close !== '}') {
        refuse(scan, 'unbalanced-brace', scan.at, 'A `}` here closes nothing.', "Open it with `{`, or write `'}'` for a brace the reader sees.")
        return nodes
      }
      scan.at += 1
      return nodes
    }
    if (character === '<') {
      const tag = tagAt(scan)
      if (tag === null) {
        appendText(nodes, '<')
        scan.at += 1
        continue
      }
      if (tag.close) {
        const name = `</${tag.tag}>`
        if (enclosure.close === null) {
          refuse(scan, 'unbalanced-tag', scan.at, `\`${name}\` closes a tag nothing opened.`, `Open it with \`<${tag.tag}>\` first.`)
          return nodes
        }
        if (enclosure.close !== name) {
          refuse(
            scan,
            'unbalanced-tag',
            scan.at,
            `\`${name}\` does not close \`${enclosure.close}\` (opened at ${enclosure.at}).`,
            `Close \`${enclosure.close}\` first, then write ${name}.`,
          )
          return nodes
        }
        scan.at += tag.length
        return nodes
      }
      const openedAt = scan.at
      scan.at += tag.length
      const children = parseSource(scan, { close: `</${tag.tag}>`, at: openedAt }, inPlural)
      if (scan.stop !== null) return children
      nodes.push({ _tag: 'Tag', tag: tag.tag, children })
      continue
    }
    if (character === '#' && inPlural) {
      scan.at += 1
      nodes.push({ _tag: 'Pound' })
      continue
    }
    appendText(nodes, literal(scan, inPlural))
  }
  return nodes
}

/** `{name}`, `{n, number}`, `{n, plural, …}` or `{v, select, …}` at the cursor; `null` when it refused. */
const argument = (scan: Scan, inPlural: boolean): MessageNode | null => {
  const openedAt = scan.at
  scan.at += 1
  const name = until(scan, ',}').trim()
  if (name === '') {
    refuse(scan, 'missing-name', openedAt, 'An argument has no name.', 'Name it (`{count}`), so the text’s parameters can be typed from it.')
    return null
  }
  if (scan.source[scan.at] === '}') {
    scan.at += 1
    return { _tag: 'Argument', name }
  }
  if (scan.source[scan.at] !== ',') {
    refuse(scan, 'unbalanced-brace', openedAt, `\`{${name}\` is never closed.`, "Close it with `}`, or write `'{'` when a brace is what the reader sees.")
    return null
  }
  scan.at += 1
  skipSpace(scan)
  const kindAt = scan.at
  const kind = until(scan, ',}{ \t\n').trim()
  // The format word is judged before its comma, so `{d, date}` hears what to write instead, not a grammar detail.
  if (kind !== 'number' && kind !== 'plural' && kind !== 'select') {
    refuseUnsupportedType(scan, kind, kindAt)
    return null
  }
  skipSpace(scan)
  if (kind === 'number') {
    // A `number` may write a style after its own comma (`{n, number, integer}`), which `numberArgument` refuses.
    if (scan.source[scan.at] === ',') scan.at += 1
    skipSpace(scan)
    return numberArgument(scan, name, kindAt)
  }
  if (scan.source[scan.at] !== ',') {
    refuse(scan, 'missing-comma', kindAt, `\`${kind}\` writes what it makes after a \`,\`.`, `Write \`{${name}, ${kind}, …}\`.`)
    return null
  }
  scan.at += 1
  skipSpace(scan)
  if (kind === 'plural') {
    const branches = readBranches(scan, 'plural', openedAt, inPlural)
    return branches === null ? null : { _tag: 'Plural', name, exact: branches.exact, cases: branches.cases }
  }
  const branches = readBranches(scan, 'select', openedAt, inPlural)
  return branches === null ? null : { _tag: 'Select', name, cases: branches.cases }
}

/** `selectordinal`, `date`, `time` and the rest: each names how to write what the author wanted instead. */
const refuseUnsupportedType = (scan: Scan, kind: string, at: number): void => {
  if (kind === 'selectordinal') {
    refuse(
      scan,
      'unsupported-type',
      at,
      '`selectordinal` needs the language’s ordinal rules, which this catalogue does not read.',
      'Split into two keys (one for `1st`, one for the rest), or use a `select` with the exact words.',
    )
    return
  }
  if (kind === 'date' || kind === 'time') {
    refuse(
      scan,
      'unsupported-type',
      at,
      `\`{…, ${kind}}\` is not part of a message.`,
      'Pass a date parameter and let `TextKit` write it in the reader’s language and zone.',
    )
    return
  }
  refuse(
    scan,
    'unsupported-type',
    at,
    `\`${kind}\` is not a message format this catalogue reads.`,
    'Write `{name}`, `{n, number}`, `{n, plural, …}` or `{v, select, …}`.',
  )
}

/**
 * `{n, number}`, and the styles ICU would take (`{n, number, ::currency/EUR}`, `{n, number, integer}`) are refused: the
 * language already decides its digits, grouping and fraction digits.
 */
const numberArgument = (scan: Scan, name: string, at: number): MessageNode | null => {
  const style = until(scan, '}').trim()
  if (scan.source[scan.at] !== '}') {
    refuse(scan, 'unbalanced-brace', at, `\`{${name}, number\` is never closed.`, 'Close it with `}`.')
    return null
  }
  scan.at += 1
  if (style !== '') {
    refuse(
      scan,
      'unsupported-style',
      at,
      `\`${style}\` styles a number by hand.`,
      'Drop the style (`{n, number}`): the reader’s language already writes its own digits, grouping and fraction digits.',
    )
    return null
  }
  return { _tag: 'Number', name }
}

interface Branches {
  readonly exact: ReadonlyMap<number, ReadonlyArray<MessageNode>>
  readonly cases: ReadonlyMap<string, ReadonlyArray<MessageNode>>
}

/** `=0 {…} one {…} other {…}` until the argument's `}`; `=N` keys land in `exact`, category words in `cases`. */
const readBranches = (scan: Scan, kind: 'plural' | 'select', openedAt: number, inPlural: boolean): Branches | null => {
  const exact = new Map<number, ReadonlyArray<MessageNode>>()
  const cases = new Map<string, ReadonlyArray<MessageNode>>()
  while (scan.stop === null) {
    skipSpace(scan)
    if (scan.at >= scan.source.length) {
      refuse(scan, 'unbalanced-brace', openedAt, `\`${kind}\` is never closed.`, 'Close it with `}`.')
      return null
    }
    if (scan.source[scan.at] === '}') {
      scan.at += 1
      break
    }
    const keyAt = scan.at
    const key = until(scan, '{},').trim()
    skipSpace(scan)
    if (scan.source[scan.at] !== '{') {
      refuse(scan, 'unbalanced-brace', keyAt, `\`${key}\` opens no branch: a \`${kind}\` branch is written \`${key} {…}\`.`, `Write its text: \`${key} {…}\`.`)
      return null
    }
    scan.at += 1
    const branch = parseSource(scan, { close: '}', at: scan.at - 1 }, kind === 'plural' || inPlural)
    if (scan.stop !== null) return null
    if (key.startsWith('=')) {
      const value = Number(key.slice(1))
      if (!Number.isInteger(value)) {
        refuse(
          scan,
          'invalid-selector',
          keyAt,
          `\`${key}\` is not an exact count.`,
          'Write `=0` for an exact count, or a plural category (`one`, `few`, `many`, `other`).',
        )
        return null
      }
      exact.set(value, branch)
      continue
    }
    if (!/^[a-z]+$/u.test(key)) {
      refuse(
        scan,
        'invalid-selector',
        keyAt,
        `\`${key}\` is not a plural category.`,
        'Write `=0` for an exact count, or one of `zero`, `one`, `two`, `few`, `many`, `other`.',
      )
      return null
    }
    cases.set(key, branch)
  }
  if (scan.stop !== null) return null
  if (!cases.has('other')) {
    refuse(
      scan,
      'missing-other',
      openedAt,
      `Every \`${kind}\` needs an \`other\` branch.`,
      'Add `other {…}`: every language has that category, so it is the branch that always matches.',
    )
    return null
  }
  return { exact, cases }
}

/* ----------------------------------------------- the formatter ----------------------------------------------- */

/**
 * One formatter per language, built on first use: `new Intl.PluralRules('fr')` looks the language's rules up, and a page
 * formats hundreds of texts per frame in the same one or two languages.
 */
const pluralRules = new Map<string, Intl.PluralRules>()
const numberFormats = new Map<string, Intl.NumberFormat>()

const pluralRulesFor = (language: string): Intl.PluralRules => {
  const cached = pluralRules.get(language)
  if (cached !== undefined) return cached
  const made = new Intl.PluralRules(language)
  pluralRules.set(language, made)
  return made
}

const numbersFor = (language: string): Intl.NumberFormat => {
  const cached = numberFormats.get(language)
  if (cached !== undefined) return cached
  const made = new Intl.NumberFormat(language)
  numberFormats.set(language, made)
  return made
}

interface FormatContext {
  readonly language: string
  readonly params: MessageParams
  /** The count `#` stands for: set inside a plural branch, `null` everywhere else. */
  readonly pound: number | null
}

const plain = (value: MessageParam | undefined): string => (value === undefined ? '' : String(value))

/** A param the text declares as a number; the rest is a caller's mistake, so it reads as one instead of throwing. */
const isNumber = (value: MessageParam | undefined): value is number => typeof value === 'number'

const countOf = (value: MessageParam | undefined): number => (isNumber(value) ? value : Number(plain(value)))

const textParts = (value: string): ReadonlyArray<MessagePart> => (value === '' ? [] : [{ _tag: 'Text', value }])

const appendParts = (parts: Array<MessagePart>, added: ReadonlyArray<MessagePart>): void => {
  for (const part of added) {
    const last = parts[parts.length - 1]
    if (part._tag === 'Text' && last !== undefined && last._tag === 'Text') parts[parts.length - 1] = { _tag: 'Text', value: `${last.value}${part.value}` }
    else parts.push(part)
  }
}

const formatNodes = (nodes: ReadonlyArray<MessageNode>, context: FormatContext): ReadonlyArray<MessagePart> => {
  const parts: Array<MessagePart> = []
  for (const node of nodes) appendParts(parts, formatNode(node, context))
  return parts
}

const formatNode = (node: MessageNode, context: FormatContext): ReadonlyArray<MessagePart> =>
  Match.valueTags(node, {
    Text: text => textParts(text.value),
    Argument: argument => textParts(plain(context.params[argument.name])),
    Number: number => textParts(numbersFor(context.language).format(countOf(context.params[number.name]))),
    Plural: plural => formatPlural(plural, context),
    Select: select => formatNodes(branchOf(select.cases, plain(context.params[select.name])), context),
    Tag: (tag): ReadonlyArray<MessagePart> => [{ _tag: 'Tag', tag: tag.tag, children: formatNodes(tag.children, context) }],
    Pound: () => textParts(numbersFor(context.language).format(context.pound ?? 0)),
  })

/** The branch a value picks: its own case, then `other`, which every `plural` and `select` is required to declare. */
const branchOf = (cases: ReadonlyMap<string, ReadonlyArray<MessageNode>>, key: string): ReadonlyArray<MessageNode> => cases.get(key) ?? cases.get('other') ?? []

/** An `=N` case wins over the category `Intl.PluralRules` picks (`fr` puts 0 and 1 in `one`). */
const formatPlural = (plural: Extract<MessageNode, { readonly _tag: 'Plural' }>, context: FormatContext): ReadonlyArray<MessagePart> => {
  const count = countOf(context.params[plural.name])
  const branch = plural.exact.get(count) ?? branchOf(plural.cases, pluralRulesFor(context.language).select(count))
  return formatNodes(branch, { ...context, pound: count })
}

/** A tag keeps its text and loses its pair: what a log line, a CLI row or a model reads. */
const plainText = (parts: ReadonlyArray<MessagePart>): string => parts.map(part => (part._tag === 'Tag' ? plainText(part.children) : part.value)).join('')

/**
 * `texts check` reads this: an ASCII `'` right before a placeholder quotes it, so the value vanishes and the reader sees
 * braces. `''` is the one form that does mean a lone apostrophe, and the `{` after it is a placeholder.
 */
const apostropheIssues = (source: string): ReadonlyArray<ApostropheIssue> => {
  const issues: Array<ApostropheIssue> = []
  for (let at = 0; at < source.length; at += 1) {
    if (source[at] !== "'") continue
    if (source[at + 1] === "'") {
      at += 1
      continue
    }
    if (source[at + 1] !== '{') continue
    issues.push({
      at,
      message: "An ASCII `'` before a placeholder quotes it: the reader sees `{tool}`, not the value.",
      hint: "Write `’` (U+2019) instead: `l’{tool}` prints `l’outil`. A brace the reader really sees is written `'{'`.",
    })
  }
  return issues
}
