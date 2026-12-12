import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, whenLoaded } from '@maocode/kernel'
import { localConnection } from '@maocode/sdk'
import { Clock, Effect, Fiber, FileSystem, Path, Ref, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
// The contracts module the runtime loads through `@maocode/activity`: this app does not depend on the package itself.
import { type ActivityEntry, ActivityFailure, activityScan } from '../../../plugins/activity/src/contracts.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Paint } from '../src/render/paint.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * A partial Activity read: `w` and `e` narrow the timeline by level, and one kind of the same read could not be read at
 * all. The entries that survived the level filter and the kinds that did not answer are two different things, and the
 * result has to show both: the matching error rows in full, then the kinds that were not read with the reason they gave.
 * A source failure is not an Activity entry, so it never adds to the count the header states.
 */

const minutes = 60_000

/** The kinds of this scratch home: `note` answers, `build` refuses. */
const note = 'note'
const build = 'build'

/** The reason `build` gives, short enough to stay on one wrapped row at 80 columns. */
const buildReason = 'build history is locked'

/** A seeded entry, aged from the scan's own clock: `2m ago` stays `2m ago` however long the test runs. */
type Seed = Omit<ActivityEntry, 'at'> & { readonly ageMs: number }

const entry = (fields: Pick<Seed, 'id' | 'kind' | 'ageMs' | 'level' | 'title'> & Partial<Omit<Seed, 'id' | 'kind' | 'ageMs' | 'level' | 'title'>>): Seed => ({
  detail: null,
  thread: null,
  project: null,
  inspect: null,
  ...fields,
})

/**
 * Two owners of the internal `activity.scan` seam, the way runs and observability own theirs: `note` reads the entries the
 * test seeded, stamped against the clock the scan runs on, and `build` fails with the reason it really gave.
 */
const fixture = (seeds: Ref.Ref<ReadonlyArray<Seed>>) =>
  definePlugin({
    id: 'activity-partial-fixture',
    version: '0.1.0',
    operations: [],
    setup: Effect.succeed([
      whenLoaded(
        contribute(activityScan).impl({
          name: `${note}-fixture`,
          match: { keys: [note] },
          run: input =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              return (yield* Ref.get(seeds))
                .map(({ ageMs, ...seed }): ActivityEntry => ({ ...seed, at: now - ageMs }))
                .filter(row => row.kind === note && (input.since === null || row.at >= input.since))
                .toSorted((left, right) => right.at - left.at)
                .slice(0, input.limit)
            }),
        }),
      ),
      whenLoaded(
        contribute(activityScan).impl({
          name: `${build}-fixture`,
          match: { keys: [build] },
          run: () => Effect.fail(new ActivityFailure({ message: buildReason, hint: 'Run `mao doctor`.' })),
        }),
      ),
    ]),
  })

/** Recorded frames (`NOTRECODE_SCREENSHOTS=1`): the partial result at both terminal sizes a person reads it at. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (process.env['NOTRECODE_SCREENSHOTS'] !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'e2-activity-partial')
    yield* fs.makeDirectory(directory, { recursive: true })
    const suffix = `${seen.model.width}x${seen.model.height}`
    yield* fs.writeFileString(path.join(directory, `${name}-${suffix}.txt`), `${seen.text}\n`)
    const colored = Paint.frame({ previous: undefined, next: view(seen.model, darkTheme).screen, depth: 'truecolor', cursor: null })
    yield* fs.writeFileString(path.join(directory, `${name}-${suffix}.ansi`), `${colored}\n`)
  })

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'activity' && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

const keysOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.map(row => row.key) : [])

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false }, activity: { config: { kinds: [note, build] } } } } }

describe('the activity level result beside an unreadable kind', () => {
  live(
    'shows the matching error and the reason the other kind could not be read, and counts only the entry',
    () =>
      Effect.gen(function* () {
        const entries = yield* Ref.make<ReadonlyArray<Seed>>([])
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
          plugins: [fixture(entries)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')

        // One owner answers with an error and an info row; the other cannot be read at all.
        yield* Ref.set(entries, [
          entry({ id: 'note:build', kind: note, ageMs: 2 * minutes, level: 'error', title: 'frontend build failed', detail: 'tsc exited 2' }),
          entry({ id: 'note:review', kind: note, ageMs: 40 * minutes, level: 'info', title: 'review requested on #412' }),
        ])

        yield* term.type('/activity')
        yield* frameMatching(frames, seen => seen.text.includes('/activity') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length === 3, 'the two entries and the unread kind')
        assert.deepStrictEqual(
          keysOf(opened),
          ['note:build', 'note:review', 'kind:build'],
          'newest first, the answered kind only, then the kind that could not be read',
        )
        assert.include(opened.text, '! build failed', 'the kind that could not be read is a row of the timeline')

        // `e` reads the same window at `level: 'error'`: one entry survives, and the kind that failed still has to be named.
        yield* term.type('e')
        const errors = yield* frameMatching(frames, seen => shows(seen, 'errors, last 7 days · 1 entry'), 'only the errors')
        assert.include(errors.text, '✗ frontend build failed', 'the matching error reads in full')
        assert.include(errors.text, 'tsc exited 2', 'with the detail a row has no room for')
        assert.notInclude(errors.text, 'review requested on #412', 'the info row the level dropped is absent')
        assert.include(errors.text, '! build failed', 'the kind the same read could not read is still reported')
        assert.include(errors.text, 'Reading build activity failed', 'and the reason the kind gave is kept')
        assert.include(errors.text, buildReason, 'the reason itself, not just the fact of the failure')
        assert.include(errors.text, '1 kind not read', 'the section says how many kinds never answered')
        assert.strictEqual(errors.text.includes('2 entries'), false, 'a source failure is not an entry')
        yield* record('activity-partial-errors', errors)

        // The same read at a wider terminal: the section reads in one row each, and the count still names one entry.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the timeline after the result')
        yield* term.resize(120, 40)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide timeline')
        yield* term.type('e')
        const wide = yield* frameMatching(frames, seen => shows(seen, 'errors, last 7 days · 1 entry') && seen.model.width === 120, 'the wide result')
        assert.include(wide.text, 'Reading build activity failed', 'the wide result keeps the reason')
        assert.include(wide.text, '! build failed')
        yield* record('activity-partial-errors', wide)

        // Esc closes the result, Esc the screen, and ctrl+q ends the run: the same two steps a person takes out of a view.
        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
