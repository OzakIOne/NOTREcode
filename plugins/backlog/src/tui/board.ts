import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Match, Schema } from 'effect'
import { waitEdges } from '../board.ts'
import { Link } from '../contracts.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The Backlog screen (channel-parity rank 7, the TUI half): the board the web panel draws, read as `backlog.list` answers
 * it — one section per column, in the board's own order, so Tab walks the columns left to right and the box names the one
 * the cursor is in. Every row names its own column, so two columns read in one frame even when the terminal is narrow and
 * only one section fits. `[` and `]` move the selected item a column (`backlog.move`), Enter shows the item with its
 * comments (`backlog.get`), `c` takes it for a lease (`backlog.claim`), `s` starts it on an agent (`backlog.start`) and `r`
 * reads which items can start now and why the others wait (`backlog.ready`).
 */

/**
 * One column of the board: its id is the status an item carries, and its category what finishing there means — the same
 * pair `backlog.list` answers from the board rules, so a column named anything at all still says whether it is Done.
 */
const Column = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  category: Schema.Literals(['backlog', 'todo', 'doing', 'review', 'done', 'dropped']),
})

const Claim = Schema.Struct({ holder: Schema.Struct({ id: Schema.String }), until: Schema.Int })

/** What this screen shows of an item: the list fields, not the body and spend `backlog.get` carries. */
const Item = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String,
  status: Schema.String,
  priority: Schema.String,
  tags: Schema.Array(Schema.String),
  parent: Schema.NullOr(Schema.String),
  attention: Schema.String,
  attentionNote: Schema.NullOr(Schema.String),
  links: Schema.Array(Link),
  claim: Schema.NullOr(Claim),
})

const Board = Schema.Struct({ columns: Schema.Array(Column), items: Schema.Array(Item) })

const Author = Schema.Struct({ id: Schema.String })

const Comment = Schema.Struct({ id: Schema.String, author: Author, body: Schema.String })

/** What `backlog.get` answers, in the parts this screen prints. */
const ItemDetail = Schema.Struct({
  item: Item,
  comments: Schema.Array(Comment),
  children: Schema.Array(Schema.String),
})

const ReadinessReason = Schema.Union([
  Schema.TaggedStruct('Closed', { status: Schema.String }),
  Schema.TaggedStruct('InProgress', { status: Schema.String }),
  Schema.TaggedStruct('Claimed', { holder: Author, until: Schema.Int }),
  Schema.TaggedStruct('BlockedBy', { item: Schema.String, status: Schema.String }),
  Schema.TaggedStruct('OpenChildren', { items: Schema.Array(Schema.String) }),
])

const Readiness = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.String,
  ready: Schema.Boolean,
  reasons: Schema.Array(ReadinessReason),
})

const ReadinessList = Schema.Array(Readiness)

const Started = Schema.Struct({
  item: Item,
  threadId: Schema.String,
  runId: Schema.String,
  workspace: Schema.NullOr(Schema.String),
  reviewMode: Schema.String,
})

/**
 * What a row carries: the item it names (`null` on a row that only says its column is empty) and the board's columns, left
 * to right, so an action knows which column comes before and after the item's own.
 */
const RowData = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  columns: Schema.Array(Schema.String),
})

const dataOf = (row: ScreenRow) => ScreenSpecs.decode(RowData, row.data)

/** The item a row names; a row that only says its column is empty has none, and says what to do instead of acting. */
const idOf = (row: ScreenRow): string => {
  const data = dataOf(row)
  if (data.id === null) throw new Error('pick an item first: this row only says the column is empty (Tab moves to the next column)')
  return data.id
}

const refOf = (id: string) => `b:${id}`

/**
 * The item on this row, one column over: the column the board lists before or after the item's own. The error says which
 * end the item is at, so a `]` on the last column's item gives the reason instead of a silent no-op.
 */
const neighbour = (row: ScreenRow, delta: -1 | 1) => {
  const data = dataOf(row)
  const id = idOf(row)
  const at = data.status === null ? -1 : data.columns.indexOf(data.status)
  const target = at === -1 ? undefined : data.columns[at + delta]
  if (target === undefined)
    throw new Error(
      at === -1
        ? `${refOf(id)} sits in a column this board no longer lists: re-open the screen`
        : `${refOf(id)} is in the ${delta === 1 ? 'last' : 'first'} column: nothing to move it ${delta === 1 ? 'right' : 'left'} to`,
    )
  return { id, status: target }
}

/**
 * The items each row waits on, read from the board's own edges (`waitEdges`): its `depends-on` links and every item whose
 * `blocks` link names it — one link written from both ends names the same waiter once, so a set gathers them. Parent and
 * child are the board's edge too, but `backlog.ready` holds a parent back for an open child alone, so this screen keeps
 * that out. A target this board does not hold is left out, so a row never names an item that is gone, and so is a target
 * in a Done-category column: a finished dependency holds nothing back. `Dropped` is not `Done`, so a dropped one still
 * waits. The column's category, not its name, is what decides it.
 */
const blockersOf = (columns: ReadonlyArray<Schema.Schema.Type<typeof Column>>, items: ReadonlyArray<Schema.Schema.Type<typeof Item>>) => {
  const holds = new Set(items.map(item => item.id))
  const statusOf = new Map(items.map(item => [item.id, item.status]))
  const done = new Set(columns.filter(column => column.category === 'done').map(column => column.id))
  const blockers = new Map<string, Set<string>>()
  const add = (waiter: string, awaited: string) => {
    const status = statusOf.get(awaited)
    if (!holds.has(awaited) || status === undefined || done.has(status)) return
    blockers.set(waiter, (blockers.get(waiter) ?? new Set()).add(awaited))
  }
  for (const edge of waitEdges(items)) if (edge.via === 'link') add(edge.waiter, edge.awaited)
  return blockers
}

/** How a row reads under its title: the column, the priority, then what holds it back or who holds it. */
const detailOf = (item: Schema.Schema.Type<typeof Item>, blockers: ReadonlyArray<string>) =>
  [
    item.status,
    item.priority,
    ...(blockers.length === 0 ? [] : [`blocked by ${blockers.map(refOf).join(', ')}`]),
    ...(item.claim === null ? [] : [`claimed by ${item.claim.holder.id}`]),
    ...(item.attention === 'none' ? [] : [`needs a person: ${item.attention}`]),
    refOf(item.id),
  ].join(' · ')

/** The row that keeps an empty column on the board: Tab lands on it and the box still names the column. */
const emptyRow = (column: Schema.Schema.Type<typeof Column>, columns: ReadonlyArray<string>): ScreenRow => ({
  key: `empty:${column.id}`,
  label: '(nothing)',
  detail: `nothing in ${column.name}`,
  section: column.name,
  data: { id: null, status: null, columns },
})

/** One row per item, under the section of the column it sits in, in the board's own order (priority, then freshness). */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const board = ScreenSpecs.decode(Board, output)
  const columns = board.columns.map(column => column.id)
  const blockers = blockersOf(board.columns, board.items)
  return board.columns.flatMap(column => {
    const items = board.items.filter(item => item.status === column.id)
    if (items.length === 0) return [emptyRow(column, columns)]
    return items.map((item): ScreenRow => ({
      key: item.id,
      label: item.title,
      detail: detailOf(item, [...(blockers.get(item.id) ?? [])]),
      section: column.name,
      data: { id: item.id, status: item.status, columns },
    }))
  })
}

/** One item in full: where it sits, what it waits on, who holds it, and the comments a person wrote on it. */
const itemText = (output: Schema.Json) => {
  const detail = ScreenSpecs.decode(ItemDetail, output)
  const { item } = detail
  const head = [
    `${item.title}`,
    `  ${item.status} · ${item.priority} · ${refOf(item.id)}`,
    ...(item.tags.length === 0 ? [] : [`  tags ${item.tags.join(', ')}`]),
    ...(item.claim === null ? [] : [`  claimed by ${item.claim.holder.id}`]),
    ...(item.attention === 'none' ? [] : [`  needs a person: ${item.attention}${item.attentionNote === null ? '' : ` (${item.attentionNote})`}`]),
    ...(detail.children.length === 0 ? [] : [`  children ${detail.children.map(refOf).join(', ')}`]),
    ...(item.body === '' ? [] : ['', item.body]),
  ]
  const comments =
    detail.comments.length === 0
      ? ['', 'no comment yet: notre backlog comment adds one']
      : detail.comments.flatMap(comment => ['', `  ${comment.author.id}: ${comment.body}`])
  return [...head, ...comments].join('\n')
}

/** One item's line in the readiness view: what an agent would do with it, and the read that says why it cannot. */
const reasonText = (reason: Schema.Schema.Type<typeof ReadinessReason>): string => {
  return Match.valueTags(reason, {
    Closed: reason => `closed (${reason.status})`,
    InProgress: reason => `already ${reason.status}`,
    Claimed: reason => `claimed by ${reason.holder.id}`,
    BlockedBy: reason => `waits on ${refOf(reason.item)} (${reason.status})`,
    OpenChildren: reason => `open children ${reason.items.map(refOf).join(', ')}`,
  })
}

/** What an agent can start now, ready ones first, then the ones that wait with the reason `backlog.ready` gave. */
const readyText = (output: Schema.Json) => {
  const readiness = ScreenSpecs.decode(ReadinessList, output)
  const startable = readiness.filter(entry => entry.ready).length
  if (readiness.length === 0) return 'no open item: notre backlog create adds one'
  return [
    `${TextKit.plural({ count: readiness.length, one: 'open item' })} · an agent can start ${startable} now`,
    ...readiness.flatMap(entry => [
      '',
      `  ${entry.ready ? 'start' : 'wait '} ${refOf(entry.id)} ${entry.title} · ${entry.status} · ${entry.priority}`,
      ...(entry.reasons.length === 0 ? [] : [`        ${entry.reasons.map(reasonText).join(' · ')}`]),
    ]),
  ].join('\n')
}

/** What a start did: the thread and run it made, and where its workspace is when the project gave it one. */
const startText = (output: Schema.Json) => {
  const started = ScreenSpecs.decode(Started, output)
  return [
    `${started.item.title} started`,
    `  thread ${started.threadId} · run ${started.runId} · ${started.item.status}`,
    `  workspace ${started.workspace ?? '(none: the run works in the project directory)'}`,
    `  review ${started.reviewMode}`,
  ].join('\n')
}

/** The board, a column per section; `[`/`]` move an item, Enter shows it, `c` claims it, `s` starts it, `r` reads readiness. */
const backlogScreen: ScreenSpec = {
  id: 'backlog',
  title: 'Backlog',
  slash: 'backlog',
  load: { operation: 'backlog.list', input: () => ({ limit: 500 }) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Show',
      operation: 'backlog.get',
      input: row => ({ id: refOf(idOf(row)) }),
      confirm: false,
      after: 'result',
      format: itemText,
    },
    {
      key: '[',
      label: 'Move ←',
      operation: 'backlog.move',
      input: row => neighbour(row, -1),
      confirm: false,
      after: 'reload',
    },
    {
      key: ']',
      label: 'Move →',
      operation: 'backlog.move',
      input: row => neighbour(row, 1),
      confirm: false,
      after: 'reload',
    },
    {
      key: 'c',
      label: 'Claim',
      operation: 'backlog.claim',
      input: row => ({ id: idOf(row) }),
      confirm: false,
      after: 'reload',
    },
    {
      key: 's',
      label: 'Start',
      operation: 'backlog.start',
      pickModel: true,
      input: row => ({ id: idOf(row) }),
      confirm: true,
      after: 'result',
      format: startText,
    },
    {
      key: 'r',
      label: 'Ready',
      operation: 'backlog.ready',
      input: () => ({ limit: 500 }),
      confirm: false,
      after: 'result',
      format: readyText,
    },
  ],
}

export default backlogScreen
