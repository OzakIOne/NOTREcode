import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { type DecisionAttributedAnswer, DecisionAdvice, type DecisionQuestion } from '@notrecode/runtime-contracts/decision-advice'
import { Effect, Option, Schema } from 'effect'
import type { CatalogFeature } from './catalog.ts'
import type { Commit, FeatureStatus, Signal } from './contracts.ts'
import type { AdvisoryMode } from './options.ts'

/**
 * Deterministic extractors: each turns one kind of project text into signals. They never call a model; the optional
 * model summary is a separate contribution that is off by default.
 */

const cleanInline = (text: string): string =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** `#`–`####` headings outside fenced code blocks. */
const markdownHeadings = (input: { readonly text: string; readonly location: string }): ReadonlyArray<Signal> => {
  let fenced = false
  const signals: Array<Signal> = []
  for (const line of input.text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    if (fenced) continue
    const heading = /^#{1,4}\s+(.+?)\s*#*\s*$/.exec(line)
    const text = heading?.[1] === undefined ? '' : cleanInline(heading[1])
    if (text.length > 0) signals.push({ kind: 'heading', text, location: input.location })
  }
  return signals
}

/** `<h1>`–`<h3>` of an HTML page; a Markdown page goes through `markdownHeadings`. */
const htmlHeadings = (input: { readonly text: string; readonly location: string }): ReadonlyArray<Signal> =>
  Array.from(input.text.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi), match => cleanInline(match[1] ?? ''))
    .filter(text => text.length > 0)
    .map(text => ({ kind: 'heading', text, location: input.location }))

const commandSection = /^\s*(available\s+)?(sub)?commands\s*:?\s*$/i
const otherSection = /^\s*[A-Z][A-Za-z ]*:?\s*$/

/**
 * Commands and long flags from `--help` output. Commands are the entries under a `Commands:` / `SUBCOMMANDS` section
 * (`name  description`, `name|alias  description` or `<cli> name <args>  description`); flags are every `--flag` that
 * starts an option line. Each signal keeps its description, so a flag like `--plan  Start in plan mode` matches
 * “plan mode”.
 */
const helpSignals = (input: { readonly text: string; readonly location: string; readonly cli?: string }): ReadonlyArray<Signal> => {
  const signals: Array<Signal> = []
  const seen = new Set<string>()
  const push = (signal: Signal) => {
    const key = `${signal.kind}:${signal.text}`
    if (seen.has(key)) return
    seen.add(key)
    signals.push(signal)
  }
  let inCommands = false
  for (const raw of input.text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (commandSection.test(line)) {
      inCommands = true
      continue
    }
    if (line.length > 0 && !/^\s/.test(line) && otherSection.test(line)) inCommands = false
    const option = /^\s+(-\w,\s*)?(--[a-z][\w-]*)([^\n]*)$/i.exec(line)
    if (option?.[2] !== undefined) {
      const description = cleanInline((option[3] ?? '').replace(/^\s*[<[][^>\]]*[>\]]/, ''))
      push({ kind: 'flag', text: description.length > 0 ? `${option[2]} ${description}` : option[2], location: input.location })
      continue
    }
    if (!inCommands) continue
    const prefixed =
      input.cli === undefined
        ? null
        : new RegExp(`^\\s+${input.cli.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+([a-z][\\w-]*)(?:[^\\n]*?\\s{2,}(.*))?$`).exec(line)
    if (prefixed?.[1] !== undefined) {
      const description = cleanInline(prefixed[2] ?? '')
      push({ kind: 'command', text: description.length > 0 ? `${prefixed[1]} ${description}` : prefixed[1], location: input.location })
      continue
    }
    const entry = /^\s{1,8}([a-z][\w-]*(?:\s*[|,]\s*[a-z][\w-]*)*)(?:\s+[<[][^\n]*?)?(?:\s{2,}(.*))?$/i.exec(line)
    if (entry?.[1] === undefined) continue
    const description = cleanInline(entry[2] ?? '')
    for (const name of entry[1].split(/\s*[|,]\s*/).filter(word => word !== input.cli))
      push({ kind: 'command', text: description.length > 0 ? `${name} ${description}` : name, location: input.location })
  }
  return signals
}

const packageSignals = (input: { readonly names: ReadonlyArray<string>; readonly location: string }): ReadonlyArray<Signal> =>
  input.names.filter(name => !name.startsWith('.') && name !== 'node_modules').map(name => ({ kind: 'package', text: name, location: input.location }))

/** The newest `##` section of a changelog: its title and up to `limit` bullet entries. */
interface ChangelogSection {
  readonly version: string | null
  readonly entries: ReadonlyArray<string>
}

const changelogEntries = (input: { readonly text: string; readonly limit?: number }): ChangelogSection => {
  const limit = input.limit ?? 12
  const lines = input.text.split('\n')
  const start = lines.findIndex(line => /^##\s+\S/.test(line))
  if (start === -1) return { version: null, entries: [] }
  const version = cleanInline((lines[start] ?? '').replace(/^##\s+/, ''))
  const entries: Array<string> = []
  for (const line of lines.slice(start + 1)) {
    if (/^##\s+\S/.test(line)) break
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line)
    if (bullet?.[1] !== undefined && entries.length < limit) entries.push(cleanInline(bullet[1]))
  }
  return { version, entries }
}

/** `feedEntries` strips these; `&amp;` is decoded last so `&amp;lt;` stays text, not a tag. */
const decodeXmlEntities = (text: string): string =>
  text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')

/** One entry of an Atom or RSS feed: the title and each release-note item are changelog lines, the link points at it. */
interface FeedEntry {
  readonly title: string
  readonly link: string | null
  readonly items: ReadonlyArray<string>
}

const feedTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i
const atomLink = /<link\b[^>]*\bhref\s*=\s*["']([^"']*)["']/i
const rssLink = /<link\b[^>]*>([\s\S]*?)<\/link>/i
const feedBody = /<(content(?::encoded)?|description)\b[^>]*>([\s\S]*?)<\/\1>/i
const maxItemsPerEntry = 20

/** A Chinese, Japanese or Korean line still names products in Latin (`新增 Environment 插件`), so any CJK letter marks it. */
const hasCjk = (text: string): boolean => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)

/**
 * The list items of a release-note body (escaped HTML in Atom `<content>`, HTML or Markdown in RSS), without the
 * credits GitHub appends (`by @user in #123`, `(#123, #124)`, `@a, @b`) or "made their first contribution" lines. A note
 * written in two languages (DSH: Chinese, then English) keeps the English items, which the catalog's words match.
 */
const bodyItems = (raw: string): ReadonlyArray<string> => {
  const body = decodeXmlEntities(raw.replace(/<!\[CDATA\[|\]\]>/g, ''))
  const html = [...body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => match[1] ?? '')
  const lines = html.length > 0 ? html : [...body.matchAll(/^\s*[-*]\s+(.+)$/gm)].map(match => match[1] ?? '')
  const items = lines
    .map(line =>
      decodeXmlEntities(cleanInline(line))
        .replace(/\s*\((?:#\d+(?:,\s*)?)+\)$/, '')
        .replace(/\s+in\s+(?:#\d+|https?:\/\/\S+)$/, '')
        .replace(/(?:\s+by)?(?:,?\s*(?:and\s+)?@[\w-]+)+$/, '')
        .trim(),
    )
    .filter(item => item.length > 0 && !/made their first contribution/i.test(item))
  const english = items.filter(item => !hasCjk(item))
  return (english.length > 0 ? english : items).slice(0, maxItemsPerEntry)
}

/**
 * The entries of an Atom or RSS 2.0 feed (a GitHub repository's `releases.atom`), in document order, newest first: the
 * first title and link of each entry, decoded and whitespace-collapsed, and the items of its release notes. No XML parser: a feed is flat enough that
 * splitting on `<entry` (else `<item`) reads it, and a page that is neither yields nothing.
 */
const feedEntries = (input: { readonly text: string; readonly limit?: number }): ReadonlyArray<FeedEntry> => {
  const limit = input.limit ?? 10
  const atomBlocks = input.text.split(/<entry\b/i)
  const blocks = (atomBlocks.length > 1 ? atomBlocks : input.text.split(/<item\b/i)).slice(1)
  const entries: Array<FeedEntry> = []
  for (const block of blocks) {
    if (entries.length >= limit) break
    const raw = feedTitle.exec(block)?.[1]
    const title =
      raw === undefined
        ? ''
        : decodeXmlEntities(raw.replace(/<!\[CDATA\[|\]\]>/g, ''))
            .replace(/\s+/g, ' ')
            .trim()
    if (title.length === 0) continue
    const link = atomLink.exec(block)?.[1] ?? rssLink.exec(block)?.[1]
    const body = feedBody.exec(block)?.[2]
    entries.push({ title, link: link === undefined ? null : decodeXmlEntities(link).trim(), items: body === undefined ? [] : bodyItems(body) })
  }
  return entries
}

interface JsonSchemaNode {
  readonly properties?: { readonly [key: string]: JsonSchemaNode }
}
const JsonSchemaNode: Schema.Codec<JsonSchemaNode> = Schema.Struct({
  properties: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => JsonSchemaNode),
    ),
  ),
})
const decodeJsonSchema = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonSchemaNode))

/** Property paths (`compaction.buffer`) of a JSON Schema, three levels deep. */
const configKeys = (input: { readonly text: string; readonly location: string }) =>
  Effect.map(decodeJsonSchema(input.text), root => {
    const signals: Array<Signal> = []
    const walk = (node: JsonSchemaNode, prefix: string, depth: number) => {
      if (depth > 3) return
      for (const [key, child] of Object.entries(node.properties ?? {})) {
        signals.push({ kind: 'config', text: `${prefix}${key}`, location: input.location })
        walk(child, `${prefix}${key}.`, depth + 1)
      }
    }
    walk(root, '', 1)
    return signals
  })

const conventional = /^(feat|perf)(\([^)]*\))?!?:/i

/** Commits worth a line in the report: features, performance work, breaking changes and releases. */
const isNotable = (commit: Commit): boolean =>
  conventional.test(commit.subject) || /BREAKING|^release\b|^v?\d+\.\d+\.\d+/i.test(commit.subject) || /^(add|introduce|support)\b/i.test(commit.subject)

/** What a judge said about one detection, kept beside the rule's own status so a reader can weigh both. */
interface Advice {
  /** The verdict as a detection word: `pass` is `yes`, `fail` is `no`. */
  readonly status: 'yes' | 'no'
  /** Why, in the judge's words: what it read and what decided it. */
  readonly reason: string
  /** The implementation that decided (`decide/judge-turn` by default), so a verdict is traceable. */
  readonly decidedBy: string
}

/**
 * What a judge answers, once decoded: the decision seam's verdict, its reason and who decided. Watchtower records the
 * answer as evidence beside the rule's status, so provenance is required here.
 */
type JudgeAnswer = DecisionAttributedAnswer

/**
 * A judge, injected rather than imported: `decide.ask` is reached by id (`kernelJudge`), so watchtower never depends on
 * `@notrecode/decide` and an installation without a judge fails the call instead of the scan.
 */
export type Judge = (question: DecisionQuestion) => Effect.Effect<JudgeAnswer, unknown>

export interface Detection {
  readonly status: FeatureStatus
  readonly signals: ReadonlyArray<Signal>
  /**
   * Whether a command, package or operation matched: a `yes` without one rests on two weak signals. Absent where a
   * caller built the detection from the operation registry instead of the extractors (`featuremap.operationDetection`).
   */
  readonly strong?: boolean | undefined
  /** The judge's say, only when `advisory` is `decide`; the rule's `status` above is never replaced by it. */
  readonly advice?: Advice | undefined
}

const strongKinds: ReadonlySet<Signal['kind']> = new Set(['command', 'package', 'operation'])

/**
 * Which catalog features the signals show. `yes`: a command, package or operation matches, or two independent
 * signals do; `partial`: one heading, flag, changelog line or config key; `no`: nothing matched (which only means the
 * extractors did not see it).
 */
const detect = (features: ReadonlyArray<CatalogFeature>, signals: ReadonlyArray<Signal>): ReadonlyMap<string, Detection> =>
  new Map(
    features.map(feature => {
      const matched = signals.filter(signal => feature.patterns.some(pattern => pattern.test(signal.text)))
      const strong = matched.some(signal => strongKinds.has(signal.kind))
      const status: FeatureStatus = strong || matched.length >= 2 ? 'yes' : matched.length === 1 ? 'partial' : 'no'
      return [feature.id, { status, strong, signals: matched.slice(0, 3) }]
    }),
  )

/** Features detected as `yes` or `partial`, sorted, for snapshot comparison between scans. */
const detectedIds = (detections: ReadonlyMap<string, Detection>): ReadonlyArray<string> =>
  Array.from(detections)
    .filter(([, detection]) => detection.status !== 'no')
    .map(([id]) => id)
    .sort()

/** A `partial`, or a `yes` no command, package or operation backs: the two detections a judge can improve on. */
const isWeak = (detection: Detection): boolean => detection.status === 'partial' || (detection.status === 'yes' && detection.strong === false)

/** What a `pass` requires, in the words the judge reads: the same bar the extractors apply, spelled out. */
const advisoryCriteria = (feature: CatalogFeature): string =>
  `A pass needs one of: a command, a package or an operation of ${feature.name}'s own, or two independent signals (a heading, a flag, a changelog line, a config key) that name it. ` +
  'A heading that merely mentions the topic, a roadmap entry or a single weak signal does not pass.'

/** The one question a weak detection is put to: the feature, the bar it must clear, and what the extractors matched. */
const advisoryQuestion = (feature: CatalogFeature, detection: Detection): DecisionQuestion => ({
  question: `Does this evidence support ${feature.name}?`,
  criteria: advisoryCriteria(feature),
  evidence: detection.signals
    .map(signal => `- ${signal.kind}: ${signal.text} (${signal.location})`)
    .join('\n')
    .slice(0, 20_000),
})

/**
 * Asks the judge about each weak detection, when `watchtower.advisory` is `decide`, and records its verdict beside the
 * rule's status. Off, or when the judge fails (no judge configured, an abstention, a refusal, a spent budget), the
 * detections come back exactly as the rules produced them: the advisory never changes a status.
 */
const advise = Effect.fn('watchtower advise')(function* (input: {
  readonly features: ReadonlyArray<CatalogFeature>
  readonly detections: ReadonlyMap<string, Detection>
  readonly mode: AdvisoryMode
  readonly judge: Judge
}): Effect.fn.Return<ReadonlyMap<string, Detection>> {
  if (input.mode !== 'decide') return input.detections
  const features = new Map(input.features.map(feature => [feature.id, feature]))
  const weak = Array.from(input.detections).filter(([, detection]) => isWeak(detection))
  // One judge turn per weak feature, in catalog order: a verdict is an expense, so it is never unbounded fan-out.
  const answers = yield* Effect.forEach(
    weak,
    ([id, detection]) =>
      Effect.gen(function* () {
        const feature = features.get(id)
        if (feature === undefined) return undefined
        const answer = yield* Effect.option(input.judge(advisoryQuestion(feature, detection)))

        if (Option.isNone(answer)) return undefined
        const advice: Advice = {
          status: answer.value.verdict === 'pass' ? 'yes' : 'no',
          reason: answer.value.reason,
          decidedBy: answer.value.decidedBy,
        }
        return [id, { ...detection, advice }] as const
      }),
    { concurrency: 1 },
  )

  const advised = new Map(input.detections)
  for (const answer of answers) if (answer !== undefined) advised.set(answer[0], answer[1])
  return advised
})

/**
 * The judge `advisory: 'decide'` calls: `decide.ask` by id, so watchtower never imports `@notrecode/decide`. A fault
 * (no judge loaded, a refusing or unreadable answer) fails the call, which keeps the rule's status.
 */
const kernelJudge =
  (kernel: KernelShape): Judge =>
  question =>
    DecisionAdvice.ask(kernel, { ...question, caller: 'watchtower/weak-detection' }).pipe(
      Effect.flatMap(encoded =>
        Option.match(DecisionAdvice.attributed(encoded), {
          onNone: () => Effect.fail(`${DecisionAdvice.id} answered a shape watchtower cannot read`),
          onSome: answer => Effect.succeed(answer),
        }),
      ),
    )

/** Deterministic extractors and the catalog matcher. */
export class Extractors {
  static readonly markdownHeadings = markdownHeadings
  static readonly htmlHeadings = htmlHeadings
  static readonly helpSignals = helpSignals
  static readonly packageSignals = packageSignals
  static readonly changelogEntries = changelogEntries
  static readonly feedEntries = feedEntries
  static readonly configKeys = configKeys
  static readonly isNotable = isNotable
  static readonly detect = detect
  static readonly detectedIds = detectedIds
  static readonly advise = advise
  static readonly kernelJudge = kernelJudge
}
