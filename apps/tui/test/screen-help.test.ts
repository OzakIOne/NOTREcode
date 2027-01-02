import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * `?` with a screen open (quality session P29, finding #12): it did nothing, and a screen's footer is one line that drops
 * whole groups from its end, so most of its keys were only in the screen's source. The press now opens the keys page on
 * that screen's own keys — the way out, the rows, the `/` filter, and every action with the second press a write asks for
 * — above the keys the terminal binds anywhere; Esc puts the screen back on the row it was on. Typed into the screen's
 * filter line, `?` is a character like any other, because a key never eats what the user is typing.
 */

await loadedBoot({ config: true })

/** The rows ids carry the frame's shape only: a task's id is minted per run, a config key is not. */
const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/screen-help-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const screenOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay : undefined)
const helping = (seen: Seen) => seen.model.overlay._tag === 'Help'
const inScreen = (id: string) => (seen: Seen) => screenOf(seen)?.id === id && screenOf(seen)?.loading === false && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The task-collab built-in is off by default, like the backlog it reads: both are enabled, so `/tasks` holds a row. */
const tasks = { plugins: { builtin: { inbox: { enabled: false }, backlog: { enabled: true }, 'task-collab': { enabled: true } } } }

describe('`?` on an open screen', () => {
  live(
    'lists the keys of that screen — an action says it takes two presses — and Esc puts the screen back',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(tasks)
        const connection = yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, settled, 'the ready runtime')

        yield* term.type('/tasks')
        yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen('tasks'), 'the tasks screen')
        assert.notInclude(opened.text, 'keys ·', 'no page is open before the key is pressed')

        // `?` on the screen: today nothing happens and this frame is the frame before it.
        yield* term.type('?')
        const page = yield* frameMatching(frames, helping, 'the keys of this screen')
        assert.include(page.text, 'keys · Tasks', 'the page names the screen it lists')
        assert.include(page.text, 'Claim', 'the screen’s own action is on it')
        assert.include(page.text, 'Verify twice', 'and a write says it takes two presses')
        assert.include(page.text, 'ctrl+p', 'the keys the terminal binds anywhere are under the screen’s')
        yield* snapshot('tasks', page)

        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => helping(seen) && seen.model.width === 120, 'the page at 120 columns')
        yield* snapshot('tasks', wide)

        // Esc goes back to the screen it came from, not to the thread behind it: the keys were a question about it.
        yield* term.press('escape')
        const back = yield* frameMatching(frames, inScreen('tasks'), 'the tasks screen again')
        assert.include(back.text, 'no tasks published', 'the screen came back with its rows')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    30_000,
  )

  live(
    'goes back to the row the screen was on, and `?` typed into the filter line stays a character',
    () =>
      Effect.gen(function* () {
        // Two settings this installation changed, in two plugins: the cursor has a second row to stand on.
        const home = yield* scratchHome({ tui: { mouse: false }, approvals: { mode: 'auto-edit' } })
        // `config: true` is what `notre tui` boots: the settings registry plugin, last, over every other built-in.
        const connection = yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'], config: true })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, settled, 'the ready runtime')

        yield* term.type('/config')
        yield* frameMatching(frames, seen => seen.text.includes('/config') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen('config'), 'the config screen')
        const [first, second] = (screenOf(opened)?.rows ?? []).map(row => row.key)
        assert.isDefined(second, 'a second row to stand on')

        yield* term.type('j')
        yield* frameMatching(frames, seen => inScreen('config')(seen) && screenOf(seen)?.rowKey === second, 'the second row')

        yield* term.type('?')
        yield* frameMatching(frames, helping, 'the keys of this screen')
        yield* term.press('escape')
        const back = yield* frameMatching(frames, inScreen('config'), 'the config screen again')
        assert.strictEqual(screenOf(back)?.rowKey, second, 'the row the cursor stood on is the row it comes back to')
        assert.notStrictEqual(first, second)

        // `/` narrows the list, and there `?` is a character: the filter line takes what is typed into it.
        yield* term.type('/')
        yield* frameMatching(frames, seen => inScreen('config')(seen) && screenOf(seen)?.filtering === true, 'the filter line')
        yield* term.type('?')
        const typed = yield* frameMatching(frames, seen => screenOf(seen)?.query.text === '?', 'the query holding the ?')
        assert.notStrictEqual(typed.model.overlay._tag, 'Help', 'a ? typed into the filter opens no page')
        assert.isTrue(screenOf(typed)?.filtering, 'the line still holds the keys')

        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    30_000,
  )
})
