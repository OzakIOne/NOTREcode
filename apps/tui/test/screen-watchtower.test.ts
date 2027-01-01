import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { type Connection } from '@notrecode/sdk'
import { watchtowerPlugin } from '@notrecode/watchtower'
import { Clock, Effect, Fiber, FileSystem, Layer, Path, Ref, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import * as Terminal from 'effect/Terminal'
// The store and the SQLite driver the runtime opens: this app depends on neither package, and seeding writes through the
// real store the plugin reads, never through a fixture that answers in its place.
import { migrate } from '../../../packages/storage/src/index.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import type { Commit } from '../../../plugins/watchtower/src/contracts.ts'
import { type Snapshot, makeStore, migrations } from '../../../plugins/watchtower/src/store.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Watchtower screen (VISION 3.29, the TUI half): the projects watchtower watches with when each was last scanned and
 * what moved since the last report, the “they have, we don’t” rows, Enter for the changes and `s` for a scan. Nothing is
 * mocked: two scans are written through the plugin’s own store, and the real plugin answers `watchtower.featuremap`,
 * `watchtower.diff` and `watchtower.scan` over that database.
 */

const hours = 3_600_000
const day = 24 * hours

/** A scan date and a report date are minted per run: the snapshots keep the frame's shape. */
const clean = (text: string) =>
  text
    .replace(/\d{4}-\d{2}-\d{2}/gu, '<date>')
    // A stamp over a week old reads as its month and day, which move with the wall clock: fold them, keeping the width.
    .replace(/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:, \d{4})? */gu, date => '<date>'.padEnd(date.length))

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'watchtower' && seen.model.overlay.rows.length >= 2 && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

/** One drawn row, by the label it starts with: a detail is cut at a narrow terminal, so the whole line is what a test reads. */
const rowOf = (seen: Seen, label: string) =>
  seen.text
    .split('\n')
    .map(line => line.replace(/^[│\s›]+/u, ''))
    .find(line => line.startsWith(label)) ?? ''

/** The real connection with every call it carried kept, so “an unconfirmed scan runs nothing” is a count, not a guess. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<string>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, operation]),
      inner.invokeEncoded(operation, input),
    ),
})

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * Two projects watched on this scratch home. Neither path exists, so a scan records one warning per project instead of
 * fetching anything: the screen is proven with no network and no checkout.
 */
const sources = [
  { id: 't3code', name: 't3code', cohort: 'Harnesses', localPath: '/nonexistent-t3code' },
  { id: 'opencode', name: 'OpenCode', cohort: 'Harnesses', localPath: '/nonexistent-opencode' },
]

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const commit = (hash: string, at: string, subject: string): Commit => ({ hash, at, author: 'Fixture', subject })

const alpha = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const beta = 'b1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'

/** One project’s reading in one scan: exactly what `watchtower.scan` stores, read back by `watchtower.sources`. */
const scanOf = (input: {
  readonly scanId: string
  readonly sourceId: string
  readonly at: number
  readonly head: string
  readonly commits: ReadonlyArray<Commit>
}): Snapshot => ({
  scanId: input.scanId,
  sourceId: input.sourceId,
  at: input.at,
  head: input.head,
  previousHead: null,
  commits: input.commits,
  changelog: [],
  signals: [],
  detected: [],
  summary: null,
  warnings: [],
})

/**
 * The screen's clock reads a fixed mid-June instant, so the stale scan's date never follows the real calendar (a fixture
 * from late December printed its year, and the row's truncation moved). Time still runs on from that instant.
 */
const pinnedNow = Date.UTC(2026, 5, 20, 12)
const withPinnedClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.clockWith(real => {
    const startedAt = real.currentTimeMillisUnsafe()
    const now = () => pinnedNow + (real.currentTimeMillisUnsafe() - startedAt)
    // The clock is a class: an object over it keeps every method (sleep included) and replaces only the two reads of time.
    const clock: Clock.Clock = Object.assign(Object.create(real), { currentTimeMillisUnsafe: now, currentTimeMillis: Effect.sync(now) })
    return effect.pipe(Effect.provideService(Clock.Clock, clock))
  })

/** Nine days before the pinned day: the stale project. June 11 has two digits, so the row is the same width every year. */
const staleAge = 9 * day

/**
 * Writes two recorded scans into the database the runtime will open: `t3code` nine days ago, so it is stale, and
 * `opencode` an hour ago. The migrations and the store are the plugin’s own, so the rows the screen reads are the rows a
 * scan writes.
 */
const seed = (home: string, at: number) =>
  Effect.gen(function* () {
    const stale = at - staleAge
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(home, 'data', 'notrecode.sqlite')
    yield* fs.makeDirectory(path.join(home, 'data'), { recursive: true })
    const sqlite = yield* Layer.build(SqlitePlatform.node({ filename: file }))
    yield* Effect.gen(function* () {
      yield* migrate({ plugin: 'watchtower', migrations })
      const store = makeStore(yield* SqlClient.SqlClient)
      yield* store.saveScan({
        id: 'scan-past',
        at: stale,
        snapshots: [
          scanOf({
            scanId: 'scan-past',
            sourceId: 't3code',
            at: stale,
            head: alpha,
            commits: [
              commit(alpha, new Date(stale).toISOString(), 'add the plan review screen'),
              commit(`${alpha.slice(0, 39)}1`, new Date(stale).toISOString(), 'ship a fleet dashboard'),
            ],
          }),
        ],
      })
      yield* store.saveScan({
        id: 'scan-recent',
        at: at - hours,
        snapshots: [
          scanOf({
            scanId: 'scan-recent',
            sourceId: 'opencode',
            at: at - hours,
            head: beta,
            commits: [commit(beta, new Date(at - hours).toISOString(), 'name the provider in the status line')],
          }),
        ],
      })
    }).pipe(Effect.provide(sqlite))
  })

describe('the watchtower screen', () => {
  live(
    'says which watched project is stale and what moved since the last report, and scans only on a second press',
    () =>
      withPinnedClock(
        Effect.gen(function* () {
          const home = yield* scratchHome(config)
          const at = yield* Clock.currentTimeMillis
          yield* seed(home, at)

          const calls = yield* Ref.make<ReadonlyArray<string>>([])
          const connection = recorded(
            yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'], plugins: [watchtowerPlugin({ sources })] }),
            calls,
          )
          yield* Effect.addFinalizer(() => connection.close)

          const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
          const frames = yield* makeFrames
          const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
            Effect.forkScoped,
          )

          // `/watchtower` opens the screen: the watch list with its ages, and the gaps under it.
          yield* frameMatching(frames, settled, 'the ready runtime')
          yield* term.type('/watchtower')
          // The slash rows need the exposed operations, which arrive after the first frame.
          yield* frameMatching(frames, seen => seen.text.includes('/watchtower') && seen.model.focus === 'composer', 'the slash row')
          yield* term.press('return')
          const shown = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the watchtower screen')

          // The age is on every row, and the stale one is named: nine days is past the weekly cadence, an hour is not.
          assert.match(rowOf(shown, 't3code'), /scanned [A-Z][a-z]{2} \d{1,2}/u, 'a project read over a week ago says the date it was read')
          assert.include(rowOf(shown, 't3code'), 'stale', 'a project nobody scanned in a week is called stale')
          assert.include(rowOf(shown, 'OpenCode'), 'scanned 1h ago', 'the recently scanned project says its age')
          assert.notInclude(rowOf(shown, 'OpenCode'), 'stale', 'only the stale project is marked')
          assert.include(rowOf(shown, '1. '), 'projects have it', 'the gaps the report ranks are rows of this screen too')
          // The screen lists at most eight gaps and counts the rest in one row (`gapLimit`): the map holds fewer today, so
          // the count row exists exactly when the list is full, and the report keeps every one either way.
          const gapKeys = shown.model.overlay._tag === 'Screen' ? shown.model.overlay.rows.map(row => row.key).filter(key => key.startsWith('gap:')) : []
          assert.isAtLeast(gapKeys.length, 1, 'the gaps the report ranks are rows of this screen')
          assert.isAtMost(gapKeys.length, 9, 'eight rows, and one that counts the rest')
          assert.strictEqual(gapKeys.includes('gap:more'), gapKeys.length === 9, 'a full list is the only one that counts a remainder')
          assert.include(shown.text, '[⏎] Changes since the report', 'Enter is offered by name')
          assert.include(shown.text, '[s] Scan now (fetches every project)', 'the footer says what a scan does')
          yield* snapshot('watchtower', shown)

          // Tab moves to the gaps: the box title names the section a reader is on.
          yield* term.press('tab')
          yield* frameMatching(frames, seen => seen.text.includes('Watchtower · they have'), 'the gaps section')
          yield* term.press('shift+tab')
          yield* frameMatching(frames, seen => seen.text.includes('Watchtower · watched projects ·'), 'the watch list again')

          // Enter shows what changed: the commits each project gained since the last report.
          yield* term.press('return')
          const changed = yield* frameMatching(frames, seen => shows(seen, 'watchtower.diff'), 'the changes since the last report')
          assert.include(changed.text, 'no report recorded yet', 'the diff says what it is measured against')
          assert.include(changed.text, 't3code: 2 new commit(s)')
          assert.include(changed.text, 'add the plan review screen', 'the commit a person reads is the one the scan stored')
          assert.include(changed.text, 'opencode: 1 new commit(s)')
          yield* snapshot('watchtower-changes', changed)

          // The same rows at a wider terminal: the detail a narrow one cuts is the evidence for both sizes.
          yield* term.press('escape')
          yield* frameMatching(frames, inScreen, 'the screen after the result')
          yield* term.resize(120, 40)
          const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
          assert.include(rowOf(wide, 't3code'), 'stale', 'the wide row still names the stale project')
          assert.include(rowOf(wide, 't3code'), '2 new commits', 'the wide row has room for the commits since the last report')
          assert.include(rowOf(wide, 'OpenCode'), '1 new commit')
          assert.include(wide.text, '[s] Scan now (fetches every project) twice', 'the wide footer keeps the second press and the fetch')
          yield* snapshot('watchtower-wide', wide)
          yield* term.resize(80, 24)
          yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the screen back at 80 columns')

          // `s` asks first: the first press runs nothing, and the frame is the confirmation.
          yield* term.type('s')
          const asked = yield* frameMatching(frames, seen => seen.text.includes('press s again to run it'), 'the scan confirmation')
          assert.notInclude(yield* Ref.get(calls), 'watchtower.scan', 'an unconfirmed scan calls nothing')
          yield* snapshot('watchtower-scan-confirm', asked)

          // The second press scans: every path is missing, so the answer is the warnings the scan recorded, not a failure.
          yield* term.type('s')
          const scanned = yield* frameMatching(frames, seen => shows(seen, 'watchtower.scan'), 'the scan result')
          assert.include(scanned.text, 'scanned 2 source(s) · 2 with a warning')
          assert.include(scanned.text, 'does not exist', 'each warning says what to change')
          assert.include(yield* Ref.get(calls), 'watchtower.scan', 'the confirmed press ran the scan')
          yield* snapshot('watchtower-scanned', scanned)

          // Esc closes the result back to the screen, esc closes the screen, and ctrl+q leaves.
          yield* term.press('escape', 'escape', 'ctrl+q')
          yield* Fiber.join(tui)
        }),
      ),
    60_000,
  )
})
