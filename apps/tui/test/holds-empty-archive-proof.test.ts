import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, Fiber, FileSystem, Path, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Holds screen when no plugin holds the thread (VISION 16.40, the TUI half, on a scratch home with auto-archive off).
 * `threads.archiveHolds` is the seam plugins append to; the sweep beside it also weighs queued messages, the thread's
 * `threads.autoArchive` setting and live runs. So an empty hold list is one checked fact — no plugin reports an archive
 * hold — and not a promise that the sweeper will archive the thread on its own schedule: with auto-archive off it never
 * will. Both the row and the Enter read say what was checked, and the “no thread open” row stays a different answer to a
 * different question. Enter reads the same fact the screen drew, and nothing here archives, answers or lands anything.
 */

/** Thread and run ids are minted per run: the snapshots keep the frame's shape, with either folded to `<id>`. */
const clean = (text: string) =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>').replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-holds-${name}-${seen.model.width}x${seen.model.height}.txt`))

const artifacts = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** The frame as evidence, under the order's own directory: `apps/tui/artifacts/g2-holds-empty/`. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'g2-holds-empty')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.txt`), `${clean(seen.text).trimEnd()}\n`)
  })

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'holds' && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** The rows the screen drew: their labels are what a person reads, in the order the plugins answered. */
const rowsOf = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.map(row => ({ key: row.key, label: row.label, detail: row.detail })) : []

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Auto-archive is off: no sweep will ever archive this thread, so nothing may say the thread archives on its own. */
const config = { plugins: { builtin: { inbox: { enabled: false }, threads: { config: { autoArchive: false } } } } }

const prompt = 'the parser drops the last line'

describe('the holds screen when no plugin reports an archive hold', () => {
  live(
    'says what it checked instead of promising an archive, keeps “no thread open” a different answer, and reads the same fact on Enter',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['the parser answered'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')

        // No thread open: the one row answers a different question, and never claims a hold list was checked.
        yield* term.type('/holds')
        yield* frameMatching(frames, seen => seen.text.includes('/holds') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const bare = yield* frameMatching(frames, seen => inScreen(seen) && rowsOf(seen).length === 1, 'the holds screen with no thread')
        assert.include(rowsOf(bare)[0]?.label ?? '', 'No thread open')
        assert.notInclude(rowsOf(bare)[0]?.label ?? '', 'No plugin reports an archive hold', 'no thread is not the checked-empty answer')
        assert.notInclude(bare.text, 'archives on its own schedule')
        yield* record('no-thread', bare)

        // A thread with one turn that succeeded: the agent loop's own hold is gone, and nothing else holds it.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type(prompt)
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.selected !== null && settled(seen) && seen.model.run === null && seen.model.lastRun?.state === 'completed',
          'the thread and its completed turn',
        )
        // SAFETY: `threads.list` answers `{ threads: Thread[] }`; this test reads the one id it created.
        const listed = (yield* connection.invokeEncoded('threads.list', {})) as { readonly threads: ReadonlyArray<{ readonly id: string }> }
        const threadId = listed.threads[0]?.id ?? ''
        assert.notStrictEqual(threadId, '', 'the first message created the thread')

        // The fact both views read: the seam answers no hold at all.
        // SAFETY: `threads.archiveHolds` answers `{ holds: ArchiveHold[] }`; this test reads how many there are.
        const seam = (yield* connection.invokeEncoded('threads.archiveHolds', { thread: threadId })) as { readonly holds: ReadonlyArray<unknown> }
        assert.deepStrictEqual(seam.holds, [], 'no plugin reports an archive hold')

        // The row says what was checked, and names the parts of the sweep the seam does not speak for.
        yield* term.type('/holds')
        yield* frameMatching(frames, seen => seen.text.includes('/holds') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const empty = yield* frameMatching(frames, seen => inScreen(seen) && rowsOf(seen).length === 1, 'the checked-empty answer')
        const row = rowsOf(empty)[0]
        assert.include(row?.label ?? '', 'No plugin reports an archive hold')
        assert.include(row?.detail ?? '', 'threads.autoArchive', 'the row names what the sweep weighs beside the holds')
        assert.notInclude(row?.detail ?? '', 'archives on its own schedule', 'nothing promises an archive the setting turned off')
        yield* snapshot('empty-checked', empty)
        yield* record('empty', empty)

        // Both terminal sizes are the recorded evidence: the wide frame keeps the whole detail.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        assert.include(rowsOf(wide)[0]?.label ?? '', 'No plugin reports an archive hold')
        assert.notInclude(wide.text, 'archives on its own schedule')
        yield* snapshot('empty-checked', wide)
        yield* record('empty', wide)

        // Enter reads the same fact in full: still no promise, and the same naming of what the sweep weighs itself.
        yield* term.press('return')
        const read = yield* frameMatching(frames, seen => shows(seen, 'threads.archiveHolds'), 'the empty read')
        assert.include(read.text, 'no plugin reports an archive hold')
        assert.include(read.text, 'threads.autoArchive', 'the read names what the sweep weighs beside the holds')
        assert.notInclude(read.text, 'archives on its own schedule', 'the read promises no archive either')
        yield* record('read', read)

        // Read-only, once more: the read the screen made still answers no hold.
        // SAFETY: `threads.archiveHolds` answers `{ holds: ArchiveHold[] }`; this test reads how many are left.
        const rest = (yield* connection.invokeEncoded('threads.archiveHolds', { thread: threadId })) as { readonly holds: ReadonlyArray<unknown> }
        assert.deepStrictEqual(rest.holds, [], 'the screen is read-only')

        // Escape goes back to the screen it read from, and the next one to the composer.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the holds screen again')
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.press('ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})
