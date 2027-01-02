import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Path, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * `u` on a row the filter found (dogfood order E13): the rows `config.search` returns carry the same provenance
 * `config.diff` does, so the screen unsets the installation file behind a filtered value instead of refusing it as the
 * environment. Only the value on screen is eligible: a higher priority layer — the environment, a profile, a project that
 * does not load — keeps its key, and the refusal names that source instead of blaming the environment for all of them.
 * Nothing is mocked: `config.diff`, `config.search` and `config.unset` are the real built-in config plugin's.
 */

await loadedBoot({ config: true })

const artifacts = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** Evidence next to the feature (golden rule 9), written only with `NOTRECODE_SCREENSHOTS=1`. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'e2-config-filtered')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${name}.txt`), `${seen.text}\n`)
  })

type Term = Effect.Success<ReturnType<typeof makeTestTerminal>>
type Frames = Effect.Success<typeof makeFrames>

const settled = (seen: Seen) => seen.model.connection === 'ready'
const screen = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay : undefined)
const inScreen = (seen: Seen) => screen(seen)?.id === 'config' && screen(seen)?.loading === false && settled(seen)
const keys = (seen: Seen) => (screen(seen)?.rows ?? []).map(row => row.key)
const errorOf = (seen: Seen) => screen(seen)?.error ?? ''

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** A scratch checkout whose `.notrecode/config.json` holds `config`, with no grant in the trust store: it does not load. */
const scratchProject = (config: Schema.Json) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tui-project-' })
    yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
    yield* fs.writeFileString(path.join(project, '.notrecode', 'config.json'), JSON.stringify(config))

    return project
  })

/** Reads one JSON file, the way the screen sees it: what a write left on disk. */
const readJson = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(yield* fs.readFileString(file))
  })

interface Fixture {
  /** The installation's `config.json`. */
  readonly installation: Schema.Json
  /** The project the TUI boots on, with its own `.notrecode/config.json`. */
  readonly project?: Schema.Json
  /** Variables the runtime boots with, the way `NOTRECODE_TRUST_ALL=1` reaches it in a shell. */
  readonly env?: Readonly<Record<string, string>>
}

/** The TUI on a scratch home, opened on `/config` the way a person finds it: `/config` from the slash list, then Enter. */
const start = (fixture: Fixture) =>
  Effect.gen(function* () {
    const home = yield* scratchHome(fixture.installation)
    const project = fixture.project === undefined ? null : yield* scratchProject(fixture.project)
    const connection = yield* bootedConnection({
      home,
      project,
      capabilities: ['models', 'agent-loop'],
      scripted: [{ text: ['Ready.'] }],
      config: true,
      ...(fixture.env === undefined ? {} : { env: fixture.env }),
    })
    yield* Effect.addFinalizer(() => connection.close)
    const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
    const frames = yield* makeFrames
    const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
      Effect.provideService(Terminal.Terminal, term.terminal),
      Effect.forkScoped,
    )
    yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')
    yield* term.type('/config')
    yield* frameMatching(frames, seen => seen.text.includes('/config') && seen.model.focus === 'composer', 'the slash row')
    yield* term.press('return')
    yield* frameMatching(frames, seen => inScreen(seen) && keys(seen).length > 0, 'the config rows')
    const path = yield* Path.Path

    return { home, project, term, frames, tui, path }
  })

/** `/`, the words, Enter: the list narrows through `config.search` and the filter line gives the keys back. */
const find = (term: Term, frames: Frames, query: string) =>
  Effect.gen(function* () {
    yield* term.type('/')
    yield* frameMatching(frames, seen => inScreen(seen) && screen(seen)?.filtering === true, 'the filter line')
    yield* term.type(query)
    // Every keystroke starts its own read and `rowKey` is null until an answer names a row, so waiting on it — not only on
    // the row count, which an earlier prefix of the query can already reach — waits for the answer itself. A read still in
    // flight would land after the write below and clear its refusal line.
    const narrowed = yield* frameMatching(
      frames,
      seen => inScreen(seen) && seen.text.includes(`/ ${query}`) && keys(seen).length === 1 && screen(seen)?.rowKey === keys(seen)[0],
      `the one row ${query} answers`,
    )
    yield* record(`filtered-${query}`, narrowed)
    yield* term.press('return')
    return yield* frameMatching(frames, seen => inScreen(seen) && screen(seen)?.filtering === false, 'the rows kept, the line left')
  })

/** The frame after the answering `u`: the write ran (the key left the list) or the screen refused it (its error line). */
const answered = (seen: Seen) => inScreen(seen) && screen(seen)?.confirming === null && (errorOf(seen) !== '' || seen.text.includes('No setting matches'))

/** `u` twice on the highlighted row: one press asks, the second runs or refuses. */
const unsetTwice = (term: Term, frames: Frames) =>
  Effect.gen(function* () {
    yield* term.type('u')
    yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('press u again to run it'), 'the confirmation')
    yield* term.type('u')
    return yield* frameMatching(frames, answered, 'the write to answer')
  })

/**
 * `u` once on a row the screen cannot unset: since "refuse a screen action before it asks to confirm" (990f3f286) the
 * refusal lands on the first press and nothing asks to confirm.
 */
const unsetRefused = (term: Term, frames: Frames) =>
  Effect.gen(function* () {
    yield* term.type('u')
    const refused = yield* frameMatching(frames, seen => answered(seen) && errorOf(seen) !== '', 'the refusal')

    assert.isNull(screen(refused)?.confirming ?? null, 'a refused unset never arms')
    return refused
  })

describe('the config screen after a filter', () => {
  live(
    'unsets the key the filter found at installation scope, and keeps the other setting',
    () =>
      Effect.gen(function* () {
        const { home, path, term, frames, tui } = yield* start({ installation: { approvals: { mode: 'auto-edit' }, tui: { mouse: false } } })

        const found = yield* find(term, frames, 'mouse')
        assert.deepStrictEqual(keys(found), ['tui.mouse'], 'the filter found the one setting it matches')

        const done = yield* unsetTwice(term, frames)
        yield* record('unset-installation', done)
        assert.strictEqual(errorOf(done), '', 'a value the installation file sets is one this screen unsets')
        assert.notInclude(keys(done), 'tui.mouse', 'the key the filter found left the list')
        assert.include(done.text, 'No setting matches', 'nothing this installation changed matches the query any more')
        const document = yield* readJson(path.join(home, 'config.json'))
        assert.deepStrictEqual(document, { approvals: { mode: 'auto-edit' } }, 'the installation file lost the found key and kept the other setting')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 2 s here, more when the machine is loaded.
    30_000,
  )

  live(
    'never unsets the file behind an environment value, and names the environment',
    () =>
      Effect.gen(function* () {
        const { home, path, term, frames, tui } = yield* start({
          installation: { tui: { mouse: false }, trust: { default: 'ask' } },
          env: { NOTRECODE_TRUST_ALL: '1' },
        })

        const found = yield* find(term, frames, 'trust')
        assert.deepStrictEqual(keys(found), ['trust.default'], 'the filter found the setting the environment overrides')
        assert.include(found.text, 'trusted · env', 'the row says the environment is what the reader sees')

        const done = yield* unsetRefused(term, frames)
        yield* record('unset-env', done)
        assert.match(errorOf(done), /by the environment/u, 'the refusal names the environment it cannot edit')
        const document = yield* readJson(path.join(home, 'config.json'))
        assert.deepStrictEqual(document, { tui: { mouse: false }, trust: { default: 'ask' } }, 'the file behind the environment keeps its key')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 2 s here, more when the machine is loaded.
    30_000,
  )

  live(
    'names the project that does not load instead of calling it the environment',
    () =>
      Effect.gen(function* () {
        const { home, project, path, term, frames, tui } = yield* start({ installation: {}, project: { approvals: { mode: 'auto-edit' } } })

        const found = yield* find(term, frames, 'approvals')
        assert.deepStrictEqual(keys(found), ['approvals.mode'], 'the untrusted project’s setting is listed, as what it does not apply')
        assert.include(found.text, 'ask · default', 'the value on screen is the default, because the project file does not load')

        const done = yield* unsetRefused(term, frames)
        yield* record('refused-project', done)
        assert.match(errorOf(done), /does not load/u, 'the refusal names the project layer that does not load')
        // The sentence is longer than a narrow terminal shows, so the wider frame carries it whole as evidence.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* record('refused-project-120x40', wide)
        assert.notMatch(errorOf(done), /environment/u, 'and never blames the environment for a project file')
        assert.deepStrictEqual(
          yield* readJson(path.join(project ?? '', '.notrecode', 'config.json')),
          { approvals: { mode: 'auto-edit' } },
          'the project file kept its setting',
        )
        assert.deepStrictEqual(yield* readJson(path.join(home, 'config.json')), {}, 'and the installation file gained nothing')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 2 s here, more when the machine is loaded.
    30_000,
  )
})
