import { Caller, cellWidth, defineCliCommand, Output, padToWidth, render, truncateToWidth } from '@notrecode/cli-plugin'
import { Array, Effect, Schema, Terminal } from 'effect'
import { type MarketEntry, MarketSignature, type MarketSourceStatus, pluginsCatalog } from '../contracts.ts'
import { matchesMarketQuery } from '../market-match.ts'

/**
 * `notre plugins discover`: the marketplace on the command line. It reads `plugins.catalog`, the one catalog the web
 * Discover page and an agent read too (marketplace-plan D2, chunk M5): every plugin this installation has, joined with
 * what the build's catalog and the public catalog say, and every plugin only the catalog lists. A query filters by every word
 * of it; an id prints that plugin's page and the one command that comes next.
 */

/** On, off, or not installed: what a reader decides by. */
const State = Schema.Literals(['on', 'off', 'available'])
type State = typeof State.Type

/** One row of the list: what a search reads, and what `--json` prints for it. */
const DiscoverRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  pitch: Schema.String,
  version: Schema.NullOr(Schema.String),
  state: State,
  /** `builtin`, `installed`, `hot` or `index` (only the public catalog lists it). */
  kind: Schema.String,
  /** `verified`, `unsigned`, `mismatch`; `null` for what ships with this installation. */
  signature: Schema.NullOr(MarketSignature),
  features: Schema.Array(Schema.String),
})
type DiscoverRow = typeof DiscoverRow.Type

/** One catalog source's answer, as `--json` prints it. */
const SourceLine = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  state: Schema.String,
  releases: Schema.Number,
  detail: Schema.NullOr(Schema.String),
})

/** One plugin's page: its features, use cases, where it comes from and the one command that comes next. */
const DiscoverDetail = Schema.Struct({
  ...DiscoverRow.fields,
  source: Schema.String,
  /** The catalog source that lists it; `null` when none does. */
  listedBy: Schema.NullOr(Schema.String),
  signer: Schema.NullOr(Schema.String),
  useCases: Schema.Array(Schema.String),
  declaredFeatures: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, summary: Schema.String })),
  screenshots: Schema.Number,
  next: Schema.Struct({ command: Schema.String, why: Schema.String }),
})
type DiscoverDetail = typeof DiscoverDetail.Type

/** `--json`, list form: the query it answered, every row it kept, and where the public catalog stands. */
export const DiscoverListing = Schema.Struct({ query: Schema.String, sources: Schema.Array(SourceLine), entries: Schema.Array(DiscoverRow) })

/** `--json`, one-plugin form. */
export const DiscoverAnswer = Schema.Struct({ sources: Schema.Array(SourceLine), entry: DiscoverDetail })

const stateOf = (entry: MarketEntry): State => (entry.status === 'available' ? 'available' : entry.status === 'enabled' ? 'on' : 'off')

const rowOf = (entry: MarketEntry): DiscoverRow => ({
  id: entry.id,
  name: entry.name,
  pitch: entry.pitch ?? entry.description,
  version: entry.version,
  state: stateOf(entry),
  kind: entry.kind,
  signature: entry.signature,
  features: entry.features.map(feature => feature.id),
})

/** The command a reader runs next: install it, turn it on, or read what it holds. */
const nextOf = (entry: MarketEntry) => {
  if (entry.install !== null) {
    // A plugin kept in a subfolder of its source (a repository holding several) installs from that folder, and only
    // `plugins add --path` says so: without it the line fetches the repository's root, or nothing the plugin needs.
    const folder = entry.path === null || entry.path === '' ? '' : ` --path ${entry.path}`
    // A registry that published a hash binds the install: the command carries it, so the CLI and Discover agree.
    const integrity = entry.integrity === null ? '' : ` --expected-integrity ${entry.integrity}`
    return {
      command: `notre plugins add ${entry.install}${folder}${integrity}`,
      why: `the catalog ${entry.listedBy ?? ''} lists it and this installation does not have it`,
    }
  }
  if (stateOf(entry) === 'off') return { command: `notre plugins enable ${entry.id}`, why: 'this installation has it off' }
  return { command: `notre plugins info ${entry.id}`, why: 'it is on: its settings, requirements and onboarding steps' }
}

const detailOf = (entry: MarketEntry): DiscoverDetail => ({
  ...rowOf(entry),
  source: entry.source,
  listedBy: entry.listedBy,
  signer: entry.signer,
  useCases: entry.useCases,
  declaredFeatures: entry.features.map(feature => ({ id: feature.id, title: feature.title, summary: feature.summary })),
  screenshots: entry.screenshots.length,
  next: nextOf(entry),
})

const sourceLinesOf = (sources: ReadonlyArray<MarketSourceStatus>) =>
  sources.map(source => ({ name: source.name, url: source.url, state: source.state, releases: source.releases, detail: source.detail }))

const glyphs = { on: '●', off: '○', available: '+' } satisfies Record<State, string>
const stateWords = { on: 'on', off: 'off', available: 'get' } satisfies Record<State, string>
const signatureWords = { verified: 'verified', unsigned: 'unsigned', mismatch: 'signature mismatch' } satisfies Record<MarketSignature, string>

/** The columns this row may use: the terminal's own, or 80 when nothing measured one (a pipe, a recorded run). */
const frame = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns.pipe(Effect.orElseSucceed(() => 0))

  return columns > 0 ? columns : 80
})

/** Below this many columns a pitch reads worse than none, so it moves to its own line under the id. */
const pitchRoom = 24

/** One row: the glyph, the id, the state, then the pitch, which is the only cell that yields. */
const rowLines = (row: DiscoverRow, idWidth: number, width: number): ReadonlyArray<string> => {
  const head = `${glyphs[row.state]} ${padToWidth(row.id, idWidth, 'left')}${padToWidth(stateWords[row.state], 5, 'left')}`
  const room = width - cellWidth(head)
  if (room >= pitchRoom) return [`${head}${truncateToWidth(row.pitch, room)}`]
  return [head.trimEnd(), `    ${truncateToWidth(row.pitch, width - 4)}`]
}

/** The sources' lines under the list: one per source that is not the plain fresh case, or one when none is configured. */
const sourceNotes = (sources: ReadonlyArray<MarketSourceStatus>): ReadonlyArray<string> => {
  if (Array.isReadonlyArrayEmpty(sources)) return ['no plugin catalog source is read (notre plugins catalog add-source <url>)']
  return sources.flatMap(source => {
    const said = source.detail ?? (source.state === 'fresh' ? null : `the catalog is ${source.state}`)
    return said === null ? [] : [`${source.name}: ${said}`]
  })
}

const listing = Effect.fn('plugin-manager listing')(function* (options: {
  readonly query: string
  readonly sources: ReadonlyArray<MarketSourceStatus>
  readonly entries: ReadonlyArray<DiscoverRow>
}) {
  const out = yield* Output
  yield* render(
    { query: options.query, sources: sourceLinesOf(options.sources), entries: options.entries },
    Effect.gen(function* () {
      const notes = sourceNotes(options.sources)
      if (options.entries.length === 0) {
        yield* out.line(options.query.trim() === '' ? 'the catalog lists no plugin' : `no plugin matches ${JSON.stringify(options.query)}`)
        for (const note of notes) yield* out.line(note)
        return yield* out.status('every plugin: notre plugins discover; a plugin by its source: notre plugins add <source>')
      }
      const width = yield* frame
      const idWidth = Math.max(...options.entries.map(row => cellWidth(row.id))) + 2
      for (const row of options.entries) for (const line of rowLines(row, idWidth, width)) yield* out.line(line)
      for (const note of notes) yield* out.line(note)
      const on = options.entries.filter(row => row.state === 'on').length
      const available = options.entries.filter(row => row.state === 'available').length
      const local = options.entries.length - available
      const counts = [...(local === 0 ? [] : [`${on} of ${local} on`]), ...(available === 0 ? [] : [`${available} in the catalogs`])].join(', ')
      yield* out.status(`${counts}; \`notre plugins discover <id>\` for its features and next command`)
    }),
  )
})

const detail = Effect.fn('plugin-manager detail')(function* (options: { readonly sources: ReadonlyArray<MarketSourceStatus>; readonly entry: DiscoverDetail }) {
  const out = yield* Output
  yield* render(
    { sources: sourceLinesOf(options.sources), entry: options.entry },
    Effect.gen(function* () {
      const entry = options.entry
      const width = yield* frame
      const title = entry.name.toLowerCase() === entry.id.toLowerCase() ? entry.id : `${entry.name} (${entry.id})`
      yield* out.line(`${glyphs[entry.state]} ${title}${entry.version === null ? '' : ` ${entry.version}`} · ${stateWords[entry.state]}`)
      yield* out.line(entry.pitch)
      yield* out.line(`source    ${entry.kind === 'builtin' ? 'built in' : entry.source}`)
      if (entry.listedBy !== null) yield* out.line(`catalog   ${entry.listedBy}`)
      if (entry.signature !== null) yield* out.line(`signature ${signatureWords[entry.signature]}${entry.signer === null ? '' : ` by ${entry.signer}`}`)
      if (entry.declaredFeatures.length > 0) {
        yield* out.line(`features (${entry.declaredFeatures.length})`)
        const idWidth = Math.max(...entry.declaredFeatures.map(feature => cellWidth(feature.id))) + 2
        // One line each, cut at the frame: `--json` carries every summary whole.
        for (const feature of entry.declaredFeatures)
          yield* out.line(truncateToWidth(`  ${padToWidth(feature.id, idWidth, 'left')}${feature.title}: ${feature.summary}`, width))
      }
      if (entry.useCases.length > 0) {
        yield* out.line('use cases')
        for (const useCase of entry.useCases) yield* out.line(`  ${useCase.replaceAll('**', '')}`)
      }
      if (entry.screenshots > 0) yield* out.line(`screens   ${entry.screenshots} (the web Discover page shows them)`)
      yield* out.line(`next      ${entry.next.command}`)
      yield* out.status(entry.next.why)
    }),
  )
})

/**
 * `notre plugins discover [query]`: every plugin with its pitch and state; a query filters by name, pitch, feature and
 * tag text, and an id shows that plugin's page.
 */
export const discoverCommand = defineCliCommand({
  args: Schema.Struct({
    query: Schema.optionalKey(
      Schema.String.annotate({ description: 'An id (`notre plugins discover reviews`) or words to filter names, pitches, features and tags.' }),
    ),
  }),
  flags: Schema.Struct({
    refresh: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Fetch the public plugin catalog now instead of the copy cached for hours.' })),
  }),
  prepare: () => Effect.succeed({ pluginLoad: 'once' as const, value: undefined }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const query = args.query?.trim() ?? ''
      const refresh = flags.refresh === true ? { refresh: true } : {}
      const whole = yield* caller.invoke(pluginsCatalog, refresh)
      const entry = query === '' ? undefined : whole.entries.find(each => each.id === query)
      if (entry !== undefined) return yield* detail({ sources: whole.sources, entry: detailOf(entry) })
      const matched = whole.entries.filter(each => matchesMarketQuery(each, query))
      return yield* listing({ query, sources: whole.sources, entries: matched.map(rowOf) })
    }),
})
