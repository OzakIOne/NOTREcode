import { type ScreenRow, type ScreenSpec, ScreenSpecs, type ScreenRowsContext } from '@maocode/cli-plugin/tui'
import { Schema } from 'effect'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The Sessions screen: the archive of other harnesses' sessions. `/sessions` lists every source with whether it is on and
 * how many of its sessions are indexed, `e` turns one on after a second press, `r` reads its files again, `/` searches
 * the archive (`sessions.search`, whose hits replace the sources while the line holds words), Enter shows the picked
 * session as `sessions.show` returns it and `i` — twice — imports it as a maocode thread, so a session from another tool
 * can be continued here. Every key runs an operation the kernel exposes, so the screen works on a remote connection that
 * offers them.
 */

const SourceStatus = Schema.Struct({
  source: Schema.String,
  enabled: Schema.Boolean,
  roots: Schema.Array(Schema.String),
  sessions: Schema.Int,
  lastIndexedAt: Schema.NullOr(Schema.Int),
})

/** `sessions.sources`: every source, its state and its count, beside what the index holds of the other tools. */
const Sources = Schema.Struct({
  sources: Schema.Array(SourceStatus),
  enabledExternal: Schema.Int,
  indexedExternal: Schema.Int,
  importedExternal: Schema.Int,
})

const SessionSummary = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  title: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.Int),
  updatedAt: Schema.Int,
  messages: Schema.Int,
  path: Schema.NullOr(Schema.String),
})

/** `sessions.search`: one hit is a session, the best line around the match, and how many of the words it held. */
const Hit = Schema.Struct({ session: SessionSummary, snippet: Schema.String, matches: Schema.Int, words: Schema.Int })
const Search = Schema.Struct({ hits: Schema.Array(Hit), indexing: Schema.Boolean })

/** `sessions.show`: the summary again, a page of redacted messages, and where the next page starts. */
const Shown = Schema.Struct({
  session: SessionSummary,
  messages: Schema.Array(Schema.Struct({ seq: Schema.Int, role: Schema.String, text: Schema.String })),
  next: Schema.NullOr(Schema.Int),
})

/** `sessions.index`: what one source's files did, in the counts `mao sessions index` prints. */
const Report = Schema.Struct({
  scanned: Schema.Int,
  indexed: Schema.Int,
  unchanged: Schema.Int,
  removed: Schema.Int,
  unsupported: Schema.Int,
  failed: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
})

/** `sessions.import` answers the thread it made (through `threads.import`); its title is the session's. */
const Imported = Schema.Struct({ id: Schema.String, title: Schema.String })

/** What a row is: a source whose keys turn it on and read it, or a session a search found. */
const Row = Schema.Struct({
  kind: Schema.Literals(['source', 'hit']),
  source: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  id: Schema.optionalKey(Schema.String),
})

const rowOf = (row: ScreenRow) => ScreenSpecs.decode(Row, row.data)

const labels = new Map([
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['opencode', 'opencode'],
  ['pi', 'pi'],
  ['maocode', 'maocode threads'],
])
const labelOf = (source: string) => labels.get(source) ?? source

/** The directory a session ran in, as its own name: a hit says `codex · api`, not the whole path. */
const projectOf = (cwd: string | null): string =>
  cwd === null
    ? 'no project'
    : (cwd
        .split(/[\\/]/u)
        .filter(part => part !== '')
        .at(-1) ?? cwd)

/**
 * What a source's row says under its name: whether it is on, how many sessions the index holds of it, and — when it is
 * off or unread — the key that makes it searchable next. Short enough to read whole beside the name on an 80-column
 * terminal.
 */
const detailOf = (status: Schema.Schema.Type<typeof SourceStatus>, now: number): string =>
  [
    status.enabled ? 'on' : 'off',
    TextKit.plural({ count: status.sessions, one: 'session' }),
    !status.enabled
      ? 'e enables it'
      : status.lastIndexedAt === null
        ? 'never indexed: r reads it'
        : `indexed ${TextKit.age({ now, at: status.lastIndexedAt, style: 'detail' })} · r re-reads`,
  ].join(' · ')

/** One row per source, in the order the plugin declares them, with maocode's own threads among them. */
const sourceRows = (output: Schema.Json, _also?: Schema.Json, context: ScreenRowsContext = { now: Date.now() }): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Sources, output).sources.map(status => ({
    key: status.source,
    label: `${status.enabled ? '●' : '○'} ${labelOf(status.source)}`,
    detail: detailOf(status, context.now),
    data: { kind: 'source', source: status.source, enabled: status.enabled },
  }))

/** The hits, ranked: the session, its source, the project it ran in and how old it is. */
const hitRows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { hits } = ScreenSpecs.decode(Search, output)
  // Nothing matched: one row says so and how to get out of the search, instead of an empty box.
  if (hits.length === 0) return [{ key: 'none', label: 'No session matches', detail: 'esc clears the search', data: {} }]
  return hits.map(hit => ({
    key: hit.session.id,
    label: `◈ ${hit.session.title}`,
    detail: [
      labelOf(hit.session.source),
      projectOf(hit.session.cwd),
      TextKit.age({ now: Date.now(), at: hit.session.updatedAt, style: 'detail' }),
      TextKit.plural({ count: hit.matches, one: 'match', many: 'matches' }),
    ].join(' · '),
    data: { kind: 'hit', id: hit.session.id },
  }))
}

/** A whole session: what it is, where it ran, and the redacted messages `sessions.show` answered with. */
const showText = (output: Schema.Json): string => {
  const shown = ScreenSpecs.decode(Shown, output)
  const session = shown.session
  return [
    `◈ ${session.title}`,
    `${session.id} · ${labelOf(session.source)} · ${projectOf(session.cwd)} · ${TextKit.plural({ count: session.messages, one: 'message' })} · ${TextKit.age({ now: Date.now(), at: session.updatedAt, style: 'detail' })}`,
    '',
    ...shown.messages.map(message => `[${message.seq}] ${message.role}: ${message.text}`),
    ...(shown.next === null ? [] : ['', `next page from ${shown.next}: sessions.show this id with an offset`]),
  ].join('\n')
}

/** What the read did: the counts `mao sessions index` prints, and the files it could not read. */
const indexText = (output: Schema.Json): string => {
  const report = ScreenSpecs.decode(Report, output)
  return [
    `${report.scanned} scanned · ${report.indexed} indexed · ${report.unchanged} unchanged · ${report.removed} removed · ${report.unsupported} unsupported · ${report.failed.length} failed`,
    ...report.failed.map(failure => `${failure.path}: ${failure.reason}`),
  ].join('\n')
}

/** The thread the import made: its id, then the title it took from the session, one per line so neither wraps. */
const importedText = (output: Schema.Json): string => {
  const thread = ScreenSpecs.decode(Imported, output)
  return `imported as thread ${thread.id}\n${thread.title}`
}

/** A source row, or the sentence that says the picked row is one of the other kind. */
const sourceOf = (row: ScreenRow) => {
  const data = rowOf(row)
  if (data.kind !== 'source' || data.source === undefined) throw new Error('this row is a session, not a source: esc clears the search and lists the sources')
  return { source: data.source, enabled: data.enabled === true }
}

const hitOf = (row: ScreenRow) => {
  const data = rowOf(row)
  if (data.kind !== 'hit' || data.id === undefined) throw new Error('this row is a source, not a session: press / and type a word to find one of its sessions')
  return data.id
}

const sessionsScreen: ScreenSpec = {
  id: 'sessions',
  title: 'Sessions',
  slash: 'sessions',
  load: { operation: 'sessions.sources', input: () => ({}) },
  filter: { operation: 'sessions.search', input: query => ({ query, limit: 50 }), rows: hitRows },
  rows: sourceRows,
  actions: [
    {
      key: 'return',
      label: 'Show',
      operation: 'sessions.show',
      input: row => ({ id: hitOf(row), limit: 50 }),
      confirm: false,
      after: 'result',
      format: showText,
    },
    {
      key: 'e',
      label: 'Enable',
      operation: 'sessions.enable',
      input: row => {
        const source = sourceOf(row)
        if (source.enabled) throw new Error(`${labelOf(source.source)} is already on: r reads what changed since`)
        return { source: source.source, enabled: true }
      },
      confirm: true,
      after: 'reload',
    },
    {
      key: 'r',
      label: 'Index',
      operation: 'sessions.index',
      input: row => ({ source: sourceOf(row).source }),
      confirm: false,
      after: 'result',
      format: indexText,
    },
    {
      key: 'i',
      label: 'Import',
      operation: 'sessions.import',
      input: row => ({ id: hitOf(row) }),
      confirm: true,
      after: 'result',
      format: importedText,
    },
  ],
}

export default sessionsScreen
