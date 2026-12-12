import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Connection, localConnection } from '@maocode/sdk'
import { Effect, Fiber, FileSystem, Path, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Paint } from '../src/render/paint.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Backlog screen's blocked-by detail (`GG17`): what a row says it waits on is the same set `backlog.ready` reads. An
 * item named by both directions of one link — its own `depends-on` and the other item's `blocks` — waits on that item
 * once, and a dependency that already finished in a Done-category column holds nothing back. A custom board puts its Done
 * category in a column named `Shipped`, so the screen has to read the column's category rather than its name; `Dropped`
 * stays a category of its own, so a dropped dependency still holds the row. Nothing is mocked: the real backlog plugin
 * answers `backlog.list` and `backlog.ready`, and the assertions read the same two answers.
 */

/** A board whose Done category is the column `Shipped`, plus a custom-shaped `Dropped` column of its own. */
const columns = [
  { id: 'inbox', name: 'Inbox', category: 'backlog' },
  { id: 'todo', name: 'Todo', category: 'todo' },
  { id: 'doing', name: 'Doing', category: 'doing' },
  { id: 'review', name: 'Review', category: 'review' },
  { id: 'shipped', name: 'Shipped', category: 'done' },
  { id: 'dropped', name: 'Dropped', category: 'dropped' },
]

const config = { plugins: { builtin: { backlog: { enabled: true, config: { columns } }, inbox: { enabled: false } } } }

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'backlog' && settled(seen)

/** One row of the board as the screen projected it: the item's own id, and the detail line under its title. */
const detailOf = (seen: Seen, key: string): string | undefined =>
  seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.find(row => row.key === key)?.detail : undefined

/** What a row says it waits on: the refs between `blocked by ` and the next ` · `, in the order the row names them. */
const blockedBy = (detail: string): ReadonlyArray<string> => {
  const from = detail.indexOf('blocked by ')
  if (from === -1) return []
  const rest = detail.slice(from + 'blocked by '.length)
  const end = rest.indexOf(' · ')
  return (end === -1 ? rest : rest.slice(0, end)).split(', ')
}

const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && settled(seen) && seen.text.includes(text)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const artifacts = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** The frames, under the order's own directory: `apps/tui/artifacts/g2-backlog-blockers/`. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'g2-backlog-blockers')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.txt`), `${seen.text}\n`)
    const colored = Paint.frame({ previous: undefined, next: view(seen.model, darkTheme).screen, depth: 'truecolor', cursor: null })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.ansi`), `${colored}\n`)
  })

describe('the backlog screen’s active blockers', () => {
  live(
    'counts a reciprocal depends-on/blocks pair once and leaves a Shipped dependency out, as backlog.ready reads it',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const inner: Connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'], scripted: [{ text: ['noted'] }] })
        yield* Effect.addFinalizer(() => inner.close)

        // SAFETY: `backlog.create` answers the Item it made; this test reads the id and status it seeded.
        const waiter = (yield* inner.invokeEncoded('backlog.create', {
          title: 'Ship the release note',
          status: 'todo',
          priority: 'high',
        })) as { readonly id: string }
        // SAFETY: as above: the created item's id.
        const blocker = (yield* inner.invokeEncoded('backlog.create', {
          title: 'Write the frame test',
          status: 'todo',
          priority: 'medium',
        })) as { readonly id: string }
        // SAFETY: as above: the created item's id.
        const shipped = (yield* inner.invokeEncoded('backlog.create', {
          title: 'Draft the release note',
          status: 'shipped',
          priority: 'low',
        })) as { readonly id: string }
        // SAFETY: as above: the created item's id.
        const dropped = (yield* inner.invokeEncoded('backlog.create', {
          title: 'Sketch the old cover',
          status: 'dropped',
          priority: 'low',
        })) as { readonly id: string }

        // One link, written from both ends: the waiter depends on the blocker, and the blocker blocks the waiter. The
        // other two dependencies are already closed — one in the Done-category column `Shipped`, one dropped.
        yield* inner.invokeEncoded('backlog.update', {
          id: `b:${waiter.id}`,
          addLinks: [
            { type: 'item', target: blocker.id, relation: 'depends-on' },
            { type: 'item', target: shipped.id, relation: 'depends-on' },
            { type: 'item', target: dropped.id, relation: 'depends-on' },
          ],
        })
        yield* inner.invokeEncoded('backlog.update', {
          id: `b:${blocker.id}`,
          addLinks: [{ type: 'item', target: waiter.id, relation: 'blocks' }],
        })

        const term = yield* makeTestTerminal({ columns: 120, rows: 40 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection: inner, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen), 'the ready runtime')

        yield* term.type('/backlog')
        yield* frameMatching(frames, seen => seen.text.includes('/backlog') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const board = yield* frameMatching(frames, seen => inScreen(seen) && detailOf(seen, waiter.id) !== undefined, 'the board')

        // The row names the open blocker once, leaves out the dependency that finished in `Shipped`, and still names the
        // dropped one: `Dropped` is not `Done`, so the readiness rules count it, and the row says what they say.
        const detail = detailOf(board, waiter.id) ?? ''
        assert.deepStrictEqual(
          blockedBy(detail),
          [`b:${blocker.id}`, `b:${dropped.id}`],
          'the reciprocal link counts once, and a Shipped dependency is not named',
        )
        assert.include(board.text, `blocked by b:${blocker.id}`, 'the frame carries the row detail')
        yield* record('blocked-wide', board)

        // `r` reads readiness through `backlog.ready`: the same two waits, the blocker once, and no word of the Shipped one.
        yield* term.type('r')
        const ready = yield* frameMatching(frames, seen => shows(seen, 'an agent can start'), 'the readiness')
        assert.strictEqual(ready.text.split(`waits on b:${blocker.id}`).length - 1, 1, 'backlog.ready names the open blocker once, as the row does')
        assert.include(ready.text, `waits on b:${dropped.id}`, 'a dropped dependency still waits, exactly as the row says')
        assert.notInclude(ready.text, `b:${shipped.id}`, 'the item finished in Shipped holds nothing back')
        assert.include(ready.text, `start b:${blocker.id}`, 'the blocker itself has nothing in its way')
        yield* record('ready', ready)

        // The same row at a narrow terminal, where the box names one column at a time.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => inScreen(seen) && detailOf(seen, waiter.id) !== undefined, 'the board again')
        yield* term.resize(80, 24)
        const narrow = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the narrow frame')
        assert.include(narrow.text, 'Backlog · ', 'the box names the column on a narrow terminal too')
        yield* record('blocked-narrow', narrow)

        // Esc closes the screen and ctrl+q ends the run: the steps a person takes out of a view.
        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
