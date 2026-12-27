// oxlint-disable-next-line no-restricted-imports -- counts the rows every plugin's statements return: the driver's own prototype is the one place all of them pass, and no Effect service sees them
import { DatabaseSync, type SQLOutputValue, StatementSync } from 'node:sqlite'

type Row = Record<string, SQLOutputValue>

/** What one operation asked of the database: how often, how many rows came back, and how many characters they hold. */
export interface ReadCost {
  readonly statements: number
  readonly rows: number
  readonly characters: number
  /** The rows each statement's text returned, and how often it ran: what a failure names. */
  readonly byText: ReadonlyMap<string, { readonly runs: number; readonly rows: number }>
}

/** The statements that ran or returned the most, busiest first, short enough for a failure message. */
export const busiest = (cost: ReadCost) =>
  [...cost.byText]
    .toSorted(([, a], [, b]) => b.runs + b.rows - a.runs - a.rows)
    .slice(0, 3)
    .map(([text, ran]) => `${String(ran.runs)} runs, ${String(ran.rows)} rows: ${text.replaceAll(/\s+/gu, ' ').trim().slice(0, 160)}`)

const charactersOf = (row: Row) => Object.values(row).reduce((total: number, cell) => total + (typeof cell === 'string' ? cell.length : 8), 0)

/** Counts every statement of this process between `start` and `stop`, and remembers each one's text for its plan. */
export class StatementCounter {
  readonly texts = new Set<string>()
  #cost = { statements: 0, rows: 0, characters: 0 }
  #byText = new Map<string, { runs: number; rows: number }>()
  #counting = false
  readonly #original = StatementSync.prototype.all

  install() {
    const original = this.#original
    const note = (text: string, rows: ReadonlyArray<Row>) => this.#note(text, rows)
    const counted = function (this: StatementSync, ...bindings: Parameters<StatementSync['all']>) {
      const rows = original.apply(this, bindings)
      note(this.sourceSQL, rows)
      return rows
    }
    Object.defineProperty(StatementSync.prototype, 'all', { value: counted, configurable: true, writable: true })
  }

  uninstall() {
    StatementSync.prototype.all = this.#original
  }

  #note(text: string, rows: ReadonlyArray<Row>) {
    // The bus and the client registry write and read on their own time, whatever operation runs.
    if (!this.#counting || !/^\s*(?:SELECT|WITH)/iu.test(text) || /bus_events|server_client/u.test(text)) return
    this.texts.add(text)
    const ran = this.#byText.get(text) ?? { runs: 0, rows: 0 }
    this.#byText.set(text, { runs: ran.runs + 1, rows: ran.rows + rows.length })
    this.#cost.statements += 1
    this.#cost.rows += rows.length
    this.#cost.characters += rows.reduce((total, row) => total + charactersOf(row), 0)
  }

  start() {
    this.#cost = { statements: 0, rows: 0, characters: 0 }
    this.#byText = new Map()
    this.#counting = true
  }

  stop(): ReadCost {
    this.#counting = false
    return { ...this.#cost, byText: this.#byText }
  }
}

const texts = (rows: ReadonlyArray<Row>, column: string) => rows.map(row => String(row[column] ?? ''))
const numbers = (rows: ReadonlyArray<Row>, column: string) => texts(rows, column).map(Number)

/** The first eight characters of an id tell it from every other here, so a clone is the row with those eight changed. */
const prefix = (id: string) => id.slice(0, 8)

/**
 * Multiplies the one real thread a home holds, with every row of every table that names it, its runs or its messages:
 * `threads` more threads of the same size, and `turns` more copies of its turns inside the thread itself. A table a plugin
 * adds later is multiplied too, without anybody listing it here.
 */
export const multiply = (input: { readonly file: string; readonly thread: string; readonly threads: number; readonly turns: number }) => {
  const db = new DatabaseSync(input.file)
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA synchronous = OFF')
  const runs = texts(db.prepare('SELECT run_id FROM runs WHERE thread_id = ?').all(input.thread), 'run_id')
  const messages = texts(db.prepare('SELECT id FROM messages WHERE thread_id = ? ORDER BY seq').all(input.thread), 'id')
  const known = [input.thread, ...runs, ...messages].map(prefix)
  if (new Set(known).size < known.length) throw new Error('two ids of the seeded thread share their first eight characters: seed it again')
  const master = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all()
  const names = texts(master, 'name')
  const virtual = names.filter((_, index) => (texts(master, 'sql')[index] ?? '').startsWith('CREATE VIRTUAL'))
  const tables = names.filter(name => !/^sqlite_|bus_events/u.test(name) && !virtual.some(each => name === each || name.startsWith(`${each}_`)))

  /** Ids that change in a copy, each with the letter its copies start with; a letter keeps two copies of two ids apart. */
  const copied = (own: boolean) =>
    [...(own ? [] : [input.thread]), ...runs, ...messages].map((id, index) => ({ from: prefix(id), letter: (index + (own ? 8 : 0)).toString(16) }))
  const copy = (name: string, own: boolean, count: number) => {
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all()
    const keys = numbers(columns, 'pk')
    const types = texts(columns, 'type')
    // A lone INTEGER primary key is the row's own number: SQLite gives the copy its own.
    const kept = texts(columns, 'name').filter((_, index) => !(keys[index] === 1 && types[index]?.toUpperCase() === 'INTEGER' && !keys.includes(2)))
    // A table of nothing but its own row number names no thread.
    if (kept.length === 0) return
    // An index over an expression has no column name to give.
    const unique = new Set([
      ...texts(columns, 'name').filter((_, index) => (keys[index] ?? 0) > 0),
      ...texts(
        db
          .prepare(
            `SELECT info.name AS name FROM pragma_index_list('${name}') AS list, pragma_index_info(list.name) AS info WHERE list."unique" = 1 AND info.name IS NOT NULL`,
          )
          .all(),
        'name',
      ),
    ])
    const renamed = (column: string) =>
      copied(own).reduce((sql, id) => `replace(${sql}, '${id.from}', printf('${id.letter}%07x', copies.n))`, `source."${column}"`)
    const isCopied = [...unique].map(column => `(typeof(source."${column}") = 'text' AND ${renamed(column)} <> source."${column}")`).join(' OR ') || '1'
    const firstText = kept.find((column, index) => unique.has(column) && /TEXT/iu.test(types[index] ?? 'TEXT')) ?? ''
    const cells = kept.map(column => {
      if (name === 'messages' && column === 'seq') return own ? `source.seq + copies.n * ${String(messages.length)}` : 'source.seq'
      // Older by a second a copy, so what is newest stays the real thread's.
      if (/(?:^|_)at$/u.test(column))
        return `CASE WHEN typeof(source."${column}") = 'integer' THEN source."${column}" - copies.n * 1000 ELSE source."${column}" END`
      const suffix = column === firstText ? `|| CASE WHEN ${isCopied} THEN '' ELSE '-' || copies.n END` : ''
      // A content hash stays a hash, or the plugin that reads it back refuses the row and its reads are never measured.
      const hashed =
        column === firstText ? `WHEN source."${column}" LIKE 'sha256:%' THEN 'sha256:' || printf('%08x', copies.n) || substr(source."${column}", 16)` : ''
      return `CASE ${hashed} WHEN typeof(source."${column}") = 'text' THEN ${renamed(column)} ${suffix} ELSE source."${column}" END`
    })
    const names_ = kept.map(column => `"${column}"`).join(', ')
    const mine = kept.flatMap(column => known.map(id => `instr(source."${column}", '${id}') > 0`)).join(' OR ')
    db.exec(`WITH RECURSIVE copies (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM copies WHERE n < ${String(count)})
      INSERT OR IGNORE INTO "${name}" (${names_}) SELECT ${cells.join(', ')} FROM "${name}" AS source, copies WHERE ${mine}`)
  }

  db.exec('BEGIN')
  if (input.threads > 0) for (const name of tables) copy(name, false, input.threads)
  if (input.turns > 0) for (const name of tables.filter(each => each !== 'threads')) copy(name, true, input.turns)
  // A message names the thread's model only where the model changed, so of a thread's turns the first one does. A copy that
  // kept the mark would be a thread that changes its model at every turn; the live threads hold one or two, the most 41.
  db.prepare(`UPDATE messages SET parts = (SELECT json_group_array(json(part.value)) FROM json_each(messages.parts) AS part
      WHERE json_extract(part.value, '$.kind') IS NOT 'agent.model')
    WHERE thread_id = ? AND seq > ? AND parts LIKE '%"agent.model"%'`).run(
    input.thread,
    numbers(db.prepare('SELECT max(seq) AS seq FROM messages WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(messages)), 'seq')[0] ?? 0,
  )
  // Every fifth thread is a subagent of the real one, which is how a coordinator's own reads grow. Last, or each child is copied with every turn.
  db.exec(`INSERT OR IGNORE INTO delegations (child_thread, parent_thread, run_id, agent, title, task, depth, created_at, reported_at)
    SELECT threads.id, '${input.thread}', (SELECT run_id FROM runs WHERE runs.thread_id = threads.id LIMIT 1), 'default', 'child', 'task', 1, 1, 2
    FROM threads WHERE threads.id <> '${input.thread}' AND threads.rowid % 5 = 0`)
  // What follows the runs' journal has read these copies already: catching up on them is work for new events, not a read.
  for (const name of tables)
    for (const column of texts(db.prepare(`PRAGMA table_info("${name}")`).all(), 'name').filter(each => each === 'cursor' || each === 'after'))
      db.exec(`UPDATE "${name}" SET "${column}" = (SELECT max(seq) FROM run_events) WHERE typeof("${column}") = 'integer'`)
  // No ANALYZE: no installation runs it, and with its numbers SQLite picks better indexes here than it does for a person.
  db.exec('COMMIT')
  const count = (table: string) => numbers(db.prepare(`SELECT count(*) AS n FROM "${table}"`).all(), 'n')[0] ?? 0
  const sizes = Object.fromEntries(tables.map(table => [table, count(table)]))
  db.close()

  return { sizes, run: runs.at(-1) ?? '', message: messages.at(-1) ?? '' }
}

/** The tables each statement reads whole, no index and no limit of its own named by its plan: `SCAN <table>`. */
export const wholeTableReads = (input: { readonly file: string; readonly texts: Iterable<string>; readonly large: ReadonlySet<string> }) => {
  const db = new DatabaseSync(input.file, { readOnly: true })
  const found = [...input.texts].flatMap(text => {
    const holes = text.split('?').length - 1
    const plan = texts(db.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...Array.from({ length: holes }, () => 1)), 'detail')
    const scanned = plan.flatMap(detail => {
      const [, alias] = /^SCAN (\S+)$/u.exec(detail) ?? []
      if (alias === undefined) return []
      const table = new RegExp(`(?:FROM|JOIN|,)\\s+"?(\\w+)"?\\s+(?:AS\\s+)?${alias}\\b`, 'iu').exec(text)?.[1] ?? alias
      return input.large.has(table) ? [table] : input.large.has(alias) ? [alias] : []
    })
    return scanned.map(table => ({ table, text: text.replaceAll(/\s+/gu, ' ').trim() }))
  })
  db.close()

  return found
}
