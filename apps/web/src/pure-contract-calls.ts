import { type CallExpression, type Expression, type ObjectExpression, parseSync, type Program, Visitor } from 'oxc-parser'
import type { Plugin } from 'vite'

/**
 * Calls that only build a value, by the name they are imported under. Constructors only: a `Schema.asserts` or
 * `Schema.decodeUnknownSync` statement throws on purpose and must stay.
 */
const builders = new Map([
  [
    'Schema',
    new Set([
      'Struct',
      'TaggedStruct',
      'TaggedError',
      'TaggedClass',
      'Class',
      'Union',
      'Literal',
      'Literals',
      'Array',
      'NonEmptyArray',
      'Record',
      'Tuple',
      'NullOr',
      'optionalKey',
      'optional',
      'String',
      'Number',
      'Int',
      'Boolean',
      'NonEmptyString',
      'Trimmed',
      'Json',
      'Unknown',
      'fromJsonString',
      'suspend',
      'withConstructorDefault',
      'isBetween',
      'isGreaterThan',
      'isGreaterThanOrEqualTo',
      'isLessThanOrEqualTo',
      'isMaxLength',
      'isMinLength',
      'isNonEmpty',
      'isPattern',
    ]),
  ],
  ['Effect', new Set(['succeed'])],
])

const mark = '/* @__PURE__ */ '

/**
 * What the fingerprint of a contract leaves out as well (`ContractDocument.withoutHelp` in the transport), so page and server still agree.
 * The server keeps these texts: the palette, the forms and the page's tools read them from there.
 */
const helpKeys = new Set(['description', 'title', 'examples'])

/**
 * The modules that declare the page's own commands, and the contract one of them takes its fields from (`page.palette.pin`). No server holds their fields' help text: a page tool (WebMCP) reads it
 * from here (`test/shown-texts.test.ts` compares every command's).
 */
const pageTexts = /\/(?:(?:apps\/web\/src\/web|plugins\/docklayout\/src)\/|packages\/runtime-contracts\/src\/search-pin\.ts)/u

/** The first two names of a call chain: `Schema.String.pipe(…)` and `Schema.TaggedError()(…)` start with a builder. */
const startsWithBuilder = (callee: Expression, imported: ReadonlyMap<string, string>): boolean => {
  if (callee.type === 'Identifier') return imported.get(callee.name) === 'defineOperation'
  if (callee.type === 'CallExpression') return startsWithBuilder(callee.callee, imported)
  if (callee.type !== 'MemberExpression' || callee.computed) return false
  if (callee.object.type !== 'Identifier') return callee.object.type !== 'Super' && startsWithBuilder(callee.object, imported)
  const owner = imported.get(callee.object.name)
  return owner !== undefined && callee.property.type === 'Identifier' && builders.get(owner)?.has(callee.property.name) === true
}

const importsABuilder = (module: string, name: string) =>
  (module === 'effect' && builders.has(name)) || (name === 'defineOperation' && module.startsWith('@notrecode/kernel'))

interface Range {
  readonly from: number
  readonly to: number
}

/** The entries of an object written out in a call that hold help text for an operation or one of its fields. */
const helpTextsIn = (definition: ObjectExpression): ReadonlyArray<Range> =>
  definition.properties.flatMap((property, index) => {
    if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier' || !helpKeys.has(property.key.name)) return []
    const next = definition.properties[index + 1]
    // The last property goes up to the closing brace, so the comma that followed it and any comment after it go too: a
    // cut at `property.end` left `{ kind: 'x', , }` behind, and a page build stopped on it.
    return [{ from: property.start, to: next?.start ?? definition.end - 1 }]
  })

/** The help text of a field, `Name.annotate({ description })`: the whole call goes when it says nothing else. */
const fieldTextsOf = (call: CallExpression): ReadonlyArray<Range> => {
  const { callee } = call
  const [annotations] = call.arguments
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return []
  if (callee.property.name !== 'annotate' && callee.property.name !== 'annotateKey') return []
  if (annotations?.type !== 'ObjectExpression') return []
  const texts = helpTextsIn(annotations)
  return texts.length > 0 && texts.length === annotations.properties.length ? [{ from: callee.object.end, to: call.end }] : texts
}

/** What the shared visitor reads and fills for the file being marked; cleared when that file's visit ends. */
let beingMarked:
  | {
      readonly body: Program['body']
      readonly imported: Map<string, string>
      readonly starts: Set<number>
      readonly helpTexts: Array<Range>
      /** The file's field texts are the page's own (`pageTexts`). */
      readonly keepsFieldTexts: boolean
    }
  | undefined

// One visitor for every file: oxc-parser keeps each visitor it compiles, with whatever its handlers hold.
const visitor = new Visitor({
  ImportSpecifier: node => {
    if (beingMarked === undefined) return
    const name = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value
    const from = beingMarked.body.find(statement => statement.type === 'ImportDeclaration' && statement.specifiers.includes(node))
    if (from?.type === 'ImportDeclaration' && importsABuilder(from.source.value, name)) beingMarked.imported.set(node.local.name, name)
  },
  CallExpression: node => {
    if (beingMarked === undefined) return
    const { helpTexts, imported, keepsFieldTexts, starts } = beingMarked
    const fieldTexts = !keepsFieldTexts && [...imported.values()].includes('Schema') ? fieldTextsOf(node) : []
    helpTexts.push(...fieldTexts)
    // A call that goes leaves the mark to the calls before it in its chain: `Schema.String` alone is no call.
    if (fieldTexts.some(({ to }) => to === node.end) || !startsWithBuilder(node.callee, imported)) return
    starts.add(node.start)
    const [definition] = node.arguments
    if (node.callee.type === 'Identifier' && definition?.type === 'ObjectExpression') helpTexts.push(...helpTextsIn(definition))
  },
})

/**
 * Marks the calls that only build a contract, so the bundler drops an operation, an error or a field nothing refers to,
 * with its texts and limits. The mark allows a drop only when the result is unused: what the page refers to stays whole.
 * `treeshake.manualPureFunctions` cannot say this for `Schema.Struct`: with Effect bundled in, Rolldown turns the call into one of a
 * plain name before it compares, and no `Schema.…` entry matches.
 *
 * An operation the page does refer to loses its help texts, its own and those of its fields.
 */
const markPureContractCalls = (code: string, id: string): string | undefined => {
  const parsed = parseSync(id, code, { lang: 'ts', sourceType: 'module' })
  if (parsed.errors.length > 0) return undefined
  const starts = new Set<number>()
  const helpTexts: Array<Range> = []
  beingMarked = { body: parsed.program.body, imported: new Map(), starts, helpTexts, keepsFieldTexts: pageTexts.test(id) }
  try {
    visitor.visit(parsed.program)
  } finally {
    beingMarked = undefined
  }
  if (starts.size === 0 && helpTexts.length === 0) return undefined
  const dropped = (from: number, except?: Range) => helpTexts.some(range => range !== except && range.from <= from && from < range.to)
  const marks = [...starts].filter(at => !dropped(at)).map(at => ({ from: at, to: at, text: mark }))
  const drops = helpTexts.filter(range => !dropped(range.from, range)).map(range => ({ ...range, text: '' }))
  // From the end, so an edit never moves the place of the next one.
  return [...marks, ...drops].toSorted((a, b) => b.from - a.from).reduce((text, edit) => text.slice(0, edit.from) + edit.text + text.slice(edit.to), code)
}

export const pureContractCalls = (): Plugin => ({
  name: 'notrecode:pure-contract-calls',
  apply: 'build',
  enforce: 'pre',
  transform: {
    filter: { id: { include: /\.ts$/u, exclude: /\/node_modules\//u } },
    handler(code, id) {
      const marked = markPureContractCalls(code, id)
      return marked === undefined ? undefined : { code: marked, map: null }
    },
  },
})
