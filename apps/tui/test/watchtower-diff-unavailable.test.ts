import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Connection } from '@notrecode/sdk'
import { watchtowerPlugin } from '@notrecode/watchtower'
import { Clock, Effect, Fiber, FileSystem, Layer, Path, Ref, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import * as Terminal from 'effect/Terminal'
// The store and the SQLite driver the runtime opens: the rows this test reads are the rows a scan writes.
import { migrate } from '../../../packages/storage/src/index.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import type { Commit } from '../../../plugins/watchtower/src/contracts.ts'
import { type Snapshot, makeStore, migrations } from '../../../plugins/watchtower/src/store.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Watchtower screen when the change count is not known. `watchtower.diff` measures the newest scan against the last
 * recorded report, so a project nobody scanned has no answer to give: the screen keeps that project's row — its name and
 * when it was last read — and says the count is unavailable, because “0 new commits, no report yet” is a claim about a
 * project nothing looked at. The frames at 80×24 and 120×40 are the evidence, under `artifacts/e2-watchtower-diff/`.
 */

await loadedBoot()

const hours = 3_600_000
const day = 24 * hours

const artifacts = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** The frame as evidence, with the dates minted per run taken out: what it keeps is the shape. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'e2-watchtower-diff')
    yield* fs.makeDirectory(directory, { recursive: true })
    const clean = seen.text.replace(/\d{4}-\d{2}-\d{2}/gu, '<date>')
    yield* fs.writeFileString(path.join(directory, `${name}.txt`), `${clean.trimEnd()}\n`)
  })

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' &&
  seen.model.overlay.id === 'watchtower' &&
  !seen.model.overlay.loading &&
  seen.model.overlay.rows.length >= 2 &&
  settled(seen)

/** Enter's answer: the result view `watchtower.diff` fills, which is where a diff nobody can measure lands. */
const showsDiff = (seen: Seen) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === 'watchtower.diff' && settled(seen)

/** The refusal line a screen draws at its footer when an action's input names why it will not run. */
const refused = (seen: Seen) => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.error !== ''

/**
 * A press on the unavailable row answered one way or the other: a refusal at the footer, or the diff the row says there
 * is nothing to show. Both are frames a test can tell apart, so the wrong one fails as an assertion rather than a wait.
 */
const answered = (seen: Seen) => refused(seen) || showsDiff(seen)

/** One drawn row, by the label it starts with: a detail is cut at a narrow terminal, so the whole line is what a test reads. */
const rowOf = (seen: Seen, label: string) =>
  seen.text
    .split('\n')
    .map(line => line.replace(/^[│\s›]+/u, ''))
    .find(line => line.startsWith(label)) ?? ''

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Two projects watched on this scratch home. Neither path exists, so a scan would record a warning, never fetch. */
const sources = [
  { id: 't3code', name: 't3code', cohort: 'Harnesses', localPath: '/nonexistent-t3code' },
  { id: 'opencode', name: 'OpenCode', cohort: 'Harnesses', localPath: '/nonexistent-opencode' },
]

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const commit = (hash: string, at: string, subject: string): Commit => ({ hash, at, author: 'Fixture', subject })

const alpha = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'

/** One project’s reading in one scan: exactly what `watchtower.scan` stores, read back by `watchtower.featuremap`. */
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

/** One recorded scan of `t3code`, nine days ago, so the project is stale as well as counted. */
const seed = (home: string, at: number) =>
  Effect.gen(function* () {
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
        at: at - 9 * day,
        snapshots: [
          scanOf({
            scanId: 'scan-past',
            sourceId: 't3code',
            at: at - 9 * day,
            head: alpha,
            commits: [
              commit(alpha, new Date(at - 9 * day).toISOString(), 'add the plan review screen'),
              commit(`${alpha.slice(0, 39)}1`, new Date(at - 9 * day).toISOString(), 'ship a fleet dashboard'),
            ],
          }),
        ],
      })
    }).pipe(Effect.provide(sqlite))
  })

/** The real connection with every call it carried kept, so “the diff was not read” is a count, not a guess. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<string>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, operation]),
      inner.invokeEncoded(operation, input),
    ),
})

/** Opens `/watchtower` on a scratch home and hands back the screen frame at each size, then leaves the terminal clean. */
const open = (options: { readonly seed: boolean; readonly changes?: boolean; readonly refusal?: boolean }) =>
  Effect.gen(function* () {
    const home = yield* scratchHome(config)
    if (options.seed) yield* seed(home, yield* Clock.currentTimeMillis)
    const calls = yield* Ref.make<ReadonlyArray<string>>([])
    const connection = recorded(
      yield* bootedConnection({
        home,
        project: null,
        capabilities: ['models', 'agent-loop'],
        plugins: [watchtowerPlugin({ sources })],
      }),
      calls,
    )
    yield* Effect.addFinalizer(() => connection.close)

    const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
    const frames = yield* makeFrames
    const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
      Effect.provideService(Terminal.Terminal, term.terminal),
      Effect.forkScoped,
    )
    yield* frameMatching(frames, settled, 'the ready runtime')
    yield* term.type('/watchtower')
    yield* frameMatching(frames, seen => seen.text.includes('/watchtower') && seen.model.focus === 'composer', 'the slash row')
    yield* term.press('return')
    const narrow = yield* frameMatching(frames, inScreen, 'the watchtower screen')
    // Enter on the first row: what the changes answer when the screen skipped its own diff read.
    const changes =
      options.changes === true ? yield* Effect.andThen(term.press('return'), frameMatching(frames, showsDiff, 'the changes since the last report')) : undefined
    if (changes !== undefined) yield* Effect.andThen(term.press('escape'), frameMatching(frames, inScreen, 'the screen after the changes'))
    yield* term.resize(120, 40)
    const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
    // The row that says the count is unavailable refuses Enter, rather than opening the diff that would print the zero the
    // row exists to avoid. It is the third row: the two projects, then the recovery row.
    const refusal =
      options.refusal === true
        ? yield* Effect.andThen(term.press('down', 'down', 'return'), frameMatching(frames, answered, 'the answer on the unavailable row'))
        : undefined
    if (refusal !== undefined) yield* Effect.andThen(term.press('escape'), frameMatching(frames, inScreen, 'the screen after the refusal'))
    yield* term.press('escape', 'escape', 'ctrl+q')
    yield* Fiber.join(tui)

    return { narrow, wide, changes, refusal, calls: yield* Ref.get(calls) }
  })

describe('the watchtower screen with a count it never read', () => {
  live(
    'says the change count is unavailable when nothing was scanned, and keeps the project and gap rows',
    () =>
      Effect.gen(function* () {
        const { narrow, wide, calls } = yield* open({ seed: false })

        // The rows are the feature map's: the watched projects with their age, and the gaps under them.
        assert.include(rowOf(narrow, 't3code'), 'never scanned', 'a project nothing read keeps its row, and says why')
        assert.include(rowOf(narrow, 'OpenCode'), 'never scanned')
        assert.include(rowOf(narrow, '1. '), 'projects have it', 'the gaps need no scan, so they are rows here too')
        assert.include(narrow.text, '[⏎] Changes since the report', 'Enter is still offered')
        assert.include(narrow.text, '[s] Scan now (fetches every project)', 'and a scan is the way out')
        // One line says the count is missing and what makes one appear; the narrow frame keeps its label whole.
        assert.include(rowOf(narrow, 'changes unavailable'), 'press s to scan')
        yield* record('unknown-80x24', narrow)

        // The count is unknown, not zero: no fabricated number and no report date.
        assert.include(rowOf(wide, 't3code'), 'never scanned · stale · changes unavailable', 'the row names the fact it lacks')
        assert.include(rowOf(wide, 'OpenCode'), 'changes unavailable')
        assert.notInclude(wide.text, '0 new commit', 'nothing was scanned, so nothing was counted')
        assert.notInclude(wide.text, 'no report yet', 'the report date is unknown too, never invented')
        assert.include(rowOf(wide, '1. '), 'projects have it', 'the wide frame keeps the gaps')
        yield* record('unknown-120x40', wide)

        assert.notInclude(calls, 'watchtower.diff', 'the diff has nothing to compare, so the screen never reads it')
      }),
    60_000,
  )

  live(
    'answers Enter with the scan that measures the changes, never the “nothing moved” nobody measured',
    () =>
      Effect.gen(function* () {
        const { changes, refusal } = yield* open({ seed: false, changes: true, refusal: true })

        // Enter on an unscanned map: the diff has no source to measure, so the answer is the scan that makes one.
        assert.isDefined(changes, 'Enter still answers, with the one press that makes a diff measurable')
        if (changes !== undefined) yield* record('unknown-changes-80x24', changes)
        assert.include(changes?.text ?? '', 'press s to scan', 'Enter names the press that measures the changes')
        assert.include(changes?.text ?? '', 'reads what moved', 'and says what the press after it buys')
        assert.notInclude(changes?.text ?? '', 'nothing moved', 'a comparison nobody ran is unavailable, never zero')

        // The row that says the count is unavailable refuses Enter with the same words: no diff to open, one way out.
        assert.isDefined(refusal, 'the unavailable row answers Enter with the reason it will not run')
        const why = refusal !== undefined && refusal.model.overlay._tag === 'Screen' ? refusal.model.overlay.error : ''
        assert.include(why, 'press s to scan', 'the refusal is the same words the result view prints')
        assert.notInclude(why, 'nothing moved')
      }),
    60_000,
  )

  live(
    'leaves a never-scanned project uncounted while a scanned one keeps its own count',
    () =>
      Effect.gen(function* () {
        const { narrow, wide, calls } = yield* open({ seed: true })

        // `t3code` was scanned, so the diff answered: its count stands, and a real zero stays a zero.
        assert.include(calls, 'watchtower.diff', 'one scanned project is something to diff, so the read happens')
        assert.include(rowOf(wide, 't3code'), '2 new commits', 'the scanned project keeps the commits the diff read')
        assert.include(rowOf(wide, 't3code'), 'stale', 'nine days is past the weekly cadence, as before')
        yield* record('partial-80x24', narrow)
        yield* record('partial-120x40', wide)

        // `opencode` was never scanned: the diff has no line for it, and silence is not zero.
        assert.include(rowOf(narrow, 'OpenCode'), 'never scanned')
        assert.include(rowOf(wide, 'OpenCode'), 'never scanned · stale · changes unavailable', 'a project nobody read has no count to print')
        assert.notInclude(rowOf(wide, 'OpenCode'), '0 new commit', 'a missing line is not a zero')
        assert.include(rowOf(wide, 'changes unavailable'), 'press s to scan')
      }),
    60_000,
  )
})
