import type { PathOpener } from '@notrecode/runtime-contracts/ui'
import { Option, Record, type Schema } from 'effect'

/**
 * What opens a workspace file an answer links to (`PathOpener`): of the openers whose extensions claim the path, the one
 * with the highest priority, its input filled. The shell names where the openers come from once at boot
 * (`page-registry.ts`); with none, a path stays code.
 */

/** A reporter's `file:line[:column]`: its path and line, or null. */
export const fileLocation = (location: string): { readonly path: string; readonly line: number } | null => {
  const parts = /^(.+?):(\d+)(?::\d+)?$/u.exec(location)
  return parts === null ? null : { path: parts[1] ?? '', line: Number(parts[2]) }
}

/** The opener that runs for a path: its words and the page command it runs with `input`. */
export interface PathOpening {
  readonly title: string
  readonly command: string
  readonly input: Record.ReadonlyRecord<string, Schema.Json>
  /** The page of this server that shows the file (`/?file=…`), when the opener names one. */
  readonly href?: string
  /** A plain press opens `href` in a new tab instead of running the command. */
  readonly newTab?: boolean
}

/**
 * The facts a link gives: its path, its line when it names one (`src/a.ts:42`), the thread the answer is in, and the
 * revision the answer was written against when it carries one. `unversioned` marks a path that revision did not hold.
 */
interface PathFacts {
  readonly path: string
  readonly line: number | undefined
  readonly threadId: string
  readonly revision?: string | undefined
  readonly unversioned?: boolean | undefined
  /** The link names a file a surface lists as changed: an opener with `change` wins. */
  readonly change?: boolean | undefined
}

const factOf = (facts: PathFacts, name: string): string | number | undefined => {
  switch (name) {
    case 'path':
      return facts.path === '' ? undefined : facts.path
    case 'line':
      return facts.line
    case 'threadId':
      return facts.threadId === '' ? undefined : facts.threadId
    case 'revision':
      return facts.revision === '' ? undefined : facts.revision
    default:
      return undefined
  }
}

/**
 * A value with its templates filled: a whole `{line}` stays a number; one naming a fact the link lacks is left out, and
 * so is an object's field (an object input such as a viewer's `source` keeps the fields the link has).
 */
const filled = (value: Schema.Json, facts: PathFacts): Option.Option<Schema.Json> => {
  if (value !== null && typeof value === 'object' && !isList(value)) return Option.some(filledObject(value, facts))
  if (typeof value !== 'string') return Option.some(value)
  const whole = /^\{([A-Za-z]+)\}$/u.exec(value)?.[1]
  if (whole !== undefined) {
    const fact = factOf(facts, whole)
    return fact === undefined ? Option.none() : Option.some(fact)
  }
  let missing = false
  const text = value.replace(/\{([A-Za-z]+)\}/gu, (_, name: string) => {
    const fact = factOf(facts, name)
    if (fact === undefined) missing = true
    return String(fact ?? '')
  })
  return missing ? Option.none() : Option.some(text)
}

const isList = (value: Schema.JsonArray | Schema.JsonObject): value is Schema.JsonArray => Array.isArray(value)

const filledObject = (value: Record.ReadonlyRecord<string, Schema.Json>, facts: PathFacts): Record.ReadonlyRecord<string, Schema.Json> =>
  Record.getSomes(Record.map(value, item => filled(item, facts)))

const extensionOf = (path: string): string => {
  const name = path.split('/').at(-1) ?? ''
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** The page an opener's `address` names, its parameters filled from the link; one naming a fact the link lacks is left out. */
const hrefOf = (address: Record.ReadonlyRecord<string, string>, facts: PathFacts): string =>
  `/?${new URLSearchParams(Object.entries(filledObject(address, facts)).map(([name, value]) => [name, String(value)]))}`

/** The opener `openers` run for a link, or undefined when none claims its path and has the facts it needs. */
export const pathOpening = (options: { readonly openers: ReadonlyArray<PathOpener>; readonly facts: PathFacts }): PathOpening | undefined => {
  const extension = extensionOf(options.facts.path)
  const fitting = options.openers
    .filter(opener => opener.extensions === undefined || opener.extensions.some(each => each.toLowerCase() === extension))
    .filter(opener => options.facts.unversioned !== true || opener.unversioned === true)
    .filter(opener => (opener.needs ?? []).every(name => factOf(options.facts, name) !== undefined))
  const ranked = (openers: ReadonlyArray<PathOpener>) =>
    openers.toSorted(
      (left, right) => (right.priority ?? 0) - (left.priority ?? 0) || `${left.plugin}:${left.id}`.localeCompare(`${right.plugin}:${right.id}`),
    )[0]
  const ordinary = fitting.filter(opener => opener.change !== true)
  const changes = fitting.filter(opener => opener.change === true)
  const winner = ranked(options.facts.change === true && changes.length > 0 ? changes : ordinary)
  if (winner === undefined) return undefined
  return {
    title: winner.title,
    command: winner.command,
    input: filledObject(winner.input, options.facts),
    ...(winner.address === undefined ? {} : { href: hrefOf(winner.address, options.facts) }),
    ...(winner.newTab === true ? { newTab: true } : {}),
  }
}

let source = (): ReadonlyArray<PathOpener> => []

/** The page's openers: the shell names the source once at boot; before that, and outside a page, there are none. */
export const pagePathOpeners = {
  opening: (facts: PathFacts) => pathOpening({ openers: source(), facts }),
  provide: (openers: () => ReadonlyArray<PathOpener>): void => {
    source = openers
  },
}
