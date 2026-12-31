import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { type Connection, localConnection } from '@notrecode/sdk'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * The Backlog screen (channel-parity rank 7, the TUI half): the board the web panel draws, as the same `backlog.list`
 * read one column at a time. Each row names its column, so two columns read in one frame; Tab moves to the next column's
 * first row, `[` and `]` move the selected item a column (`backlog.move`), Enter shows the item with its comments
 * (`backlog.get`), `c` takes it (`backlog.claim`), `s` starts it on an agent (`backlog.start`) and `r` says which items an
 * agent can start now and why the others wait (`backlog.ready`). Nothing is mocked: the real backlog plugin answers every
 * call, and every call the screen sends is recorded, so the test reads what it asked the kernel for.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** Item ids are minted per run and participant ids are uuids: the snapshots keep the frame's shape, ids folded. */
const clean = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/b:[0-9a-hjkmnp-tv-z]{4,5}\b/gu, 'b:<id>')
    .replace(/●/gu, ' ')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** The real connection, with every call it carries kept: what the screen sent is what the test reads, not a mock. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<Call>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, { operation, input }]),
      inner.invokeEncoded(operation, input),
    ),
})

/** The calls the screen made to one operation, in the order it made them. */
const callsOf = (calls: Ref.Ref<ReadonlyArray<Call>>, operation: string) =>
  Effect.map(Ref.get(calls), all => all.filter(call => call.operation === operation).map(call => call.input))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'backlog' && settled(seen)

/** The rows the screen drew: their keys are the items' own ids, in the order a person reads them. */
const keysOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.map(row => row.key) : [])

/** The row under the cursor: the action keys act on it, and a reload keeps it by key. */
const selectedOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rowKey : null)

const on = (seen: Seen, key: string) => inScreen(seen) && selectedOf(seen) === key

const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && settled(seen) && seen.text.includes(text)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The board is off by default (its setup migrates tables): the screen's ground is the plugin turned on, as a person does. */
const config = { plugins: { builtin: { backlog: { enabled: true }, inbox: { enabled: false } } } }

describe('the backlog screen', () => {
  live(
    'reads the board a column per section, moves an item between columns, refuses a blocked start and opens an item with its comments',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const home = yield* scratchHome(config)
        const inner = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], scripted: [{ text: ['noted'] }] })
        yield* Effect.addFinalizer(() => inner.close)
        const connection = recorded(inner, calls)

        // Three items in two columns: one in the first column, two in todo, and the newer todo item waits on the other.
        // SAFETY: `backlog.create` answers the Item it made; this test reads the id it seeded.
        const note = (yield* connection.invokeEncoded('backlog.create', {
          title: 'Draft the release note',
          priority: 'high',
        })) as { readonly id: string }
        // SAFETY: as above: the created item's id.
        const blocker = (yield* connection.invokeEncoded('backlog.create', {
          title: 'Write the frame test',
          status: 'todo',
          priority: 'low',
        })) as { readonly id: string }
        // SAFETY: as above: the created item's id.
        const blocked = (yield* connection.invokeEncoded('backlog.create', {
          title: 'Ship the board screen',
          status: 'todo',
          priority: 'medium',
        })) as { readonly id: string }
        yield* connection.invokeEncoded('backlog.update', {
          id: `b:${blocked.id}`,
          addLinks: [{ type: 'item', target: blocker.id, relation: 'depends-on' }],
        })
        yield* connection.invokeEncoded('backlog.comment', { id: `b:${blocker.id}`, body: 'the parser drops the last line of a chunk' })

        const term = yield* makeTestTerminal({ columns: 120, rows: 40 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen), 'the ready runtime')

        // `/backlog` opens the board: every configured column is a section, in the board's order, one row per item and a
        // row that says the column is empty, so Tab always lands on a column whose name the box shows.
        yield* term.type('/backlog')
        yield* frameMatching(frames, seen => seen.text.includes('/backlog') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length === 7, 'the board')
        assert.deepStrictEqual(
          keysOf(opened),
          [note.id, blocked.id, blocker.id, 'empty:doing', 'empty:review', 'empty:done', 'empty:dropped'],
          'items by column, highest priority first, and a row for every empty column',
        )
        yield* snapshot('backlog-board', opened)
        assert.include(opened.text, 'Backlog · Inbox · 7', 'the box names the screen, the column and how many rows it holds')
        assert.include(opened.text, 'inbox · high', 'each row names the column it sits in, so two columns read in one frame')
        assert.include(opened.text, 'todo · medium')
        assert.include(opened.text, `blocked by b:${blocker.id}`, 'a row says what it waits on')
        assert.include(opened.text, '[[] Move ←', 'the keys that move an item between columns are offered')

        // Tab takes the next column: the box names it and the cursor lands on its first row.
        yield* term.press('tab')
        const todo = yield* frameMatching(frames, seen => on(seen, blocked.id) && seen.text.includes('Backlog · Todo · 7'), 'the todo column')
        yield* snapshot('backlog-column', todo)

        // `]` moves the item one column to the right, through `backlog.move`, once.
        const beforeMove = (yield* Ref.get(calls)).length
        yield* term.type(']')
        yield* callsUntil(calls, beforeMove + 2, 'the move and its reload')
        const moved = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('doing · medium'), 'the item in the next column')
        assert.deepStrictEqual(yield* callsOf(calls, 'backlog.move'), [{ id: blocked.id, status: 'doing' }], 'one move, into the next column')
        assert.include(moved.text, 'doing · medium', 'the row moved with the item')
        yield* snapshot('backlog-moved', moved)

        // `[` takes it back: the same operation, the column before.
        const beforeBack = (yield* Ref.get(calls)).length
        yield* term.type('[')
        yield* callsUntil(calls, beforeBack + 2, 'the move back and its reload')
        yield* frameMatching(frames, seen => inScreen(seen) && selectedOf(seen) === blocked.id && seen.text.includes('todo · medium'), 'the item back')
        assert.deepStrictEqual(
          yield* callsOf(calls, 'backlog.move'),
          [
            { id: blocked.id, status: 'doing' },
            { id: blocked.id, status: 'todo' },
          ],
          'the second move is the column before the first',
        )

        // Confirming Start opens a one-use picker. Cancelling leaves the board and chat choices alone.
        const pick = Effect.gen(function* () {
          yield* term.type('s')
          yield* frameMatching(frames, seen => seen.text.includes('any other key cancels'), 'the start confirmation')
          yield* term.type('s')
          yield* frameMatching(frames, seen => seen.model.overlay._tag === 'Picker' && seen.model.pickers.length > 0, 'the start picker')
          yield* term.type('model scripted/default')
          return yield* frameMatching(frames, seen => seen.model.overlay._tag === 'Picker' && seen.text.includes('scripted/default'), 'the start model')
        })
        const picker = yield* pick
        assert.notInclude(picker.text, 'Use the defaults')
        yield* term.press('escape')
        yield* frameMatching(frames, seen => on(seen, blocked.id), 'the board after cancelling')
        assert.deepStrictEqual(yield* callsOf(calls, 'backlog.start'), [])

        yield* pick
        yield* term.press('return')
        const refused = yield* frameMatching(frames, seen => shows(seen, 'backlog.ready'), 'the blocked item')
        assert.deepStrictEqual(refused.model.choice, picker.model.choice)
        assert.deepStrictEqual(yield* callsOf(calls, 'backlog.start'), [{ id: blocked.id, model: 'scripted/default' }])

        // Enter shows the item on the row under the cursor, with the comments a person wrote on it.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => on(seen, blocked.id), 'the board after the refusal')
        yield* term.press('down')
        yield* frameMatching(frames, seen => on(seen, blocker.id), 'the item with a comment')
        yield* term.press('return')
        const item = yield* frameMatching(frames, seen => shows(seen, 'Draft the release note') || shows(seen, 'Write the frame test'), 'the item')
        assert.include(item.text, 'the parser drops the last line of a chunk', 'the comment reads in the item view')
        assert.include(item.text, 'todo · low', 'the item view names its column and priority')
        yield* snapshot('backlog-item', item)

        // `c` takes the item: `backlog.claim`, and the row says who holds it.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => on(seen, blocker.id), 'the item row after the item view')
        yield* term.type('c')
        const claimed = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('claimed by'), 'the claim')
        assert.deepStrictEqual(yield* callsOf(calls, 'backlog.claim'), [{ id: blocker.id }], 'one claim, for the caller')
        yield* snapshot('backlog-claimed', claimed)

        // `r` reads which items an agent can start now: the two it can, then the one that waits, with its reason.
        yield* term.type('r')
        const ready = yield* frameMatching(frames, seen => shows(seen, 'an agent can start'), 'the readiness')
        assert.include(ready.text, 'Draft the release note', 'a ready item reads first')
        assert.include(ready.text, 'waits on', 'the blocked item says why it waits')
        yield* snapshot('backlog-ready', ready)

        // The same board at a narrow terminal: one column's rows at a time, and the box names the column.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the board after the readiness')
        yield* term.resize(80, 24)
        const narrow = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the narrow frame')
        assert.include(narrow.text, 'Backlog · ', 'the box names the column on a narrow terminal too')
        yield* snapshot('backlog-narrow', narrow)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
