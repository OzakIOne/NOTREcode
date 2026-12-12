import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Connection, localConnection } from '@maocode/sdk'
import { skillsPlugin } from '@maocode/skills'
import { Effect, Fiber, FileSystem, Path, Ref, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Skills screen's refusal (VISION, the TUI half of rank 7): a skill another harness keeps that `skills.importable`
 * classifies `invalid` is listed with the reason a copy cannot carry it, and pressing `i` there never sends
 * `skills.import`. The kernel keeps its own refusal — this one only declines an input it was already told is invalid, so
 * the reader learns why on the screen instead of from a call that fails.
 *
 * Nothing is mocked: the real skills plugin answers on a temp installation and a temp harness home, and the connection is
 * the real local runtime with every call it carried recorded beside it.
 */

const skillMd = (description: string, body: string) => `---\nname: ignored\ndescription: ${description}\n---\n\n${body}\n`

/** One call the TUI really made: what the screen sent, which is what the test reads. */
interface Call {
  readonly operation: string
  readonly input: unknown
}

/** The real connection, with every encoded call kept: a refusal shows up as a call that was never sent. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<Call>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, { operation, input }]),
      inner.invokeEncoded(operation, input),
    ),
})

const snapshots = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** Frames are evidence (golden rule 9): written only with `NOTRECODE_SCREENSHOTS=1`, so a run never rewrites them. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!snapshots) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'e2-skills-invalid')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.txt`), `${seen.text}\n`)
  })

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'skills' && settled(seen)
const onRow = (seen: Seen, key: string) => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rowKey === key
/** The refusal the screen itself printed under its rows: the blocked input, not a call that came back a failure. */
const refused = (seen: Seen, text: string) => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.error.includes(text)

/** A real clock: the TUI loop and its frame waits run on it, so `it.live` is what the frames need. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the skills screen on an invalid candidate', () => {
  live(
    'lists the reason a copy cannot carry it and never sends skills.import, at 80x24 and 120x40',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        // The skill folder a copy refuses: its name is not a valid skill name, so `skills.importable` says `invalid`.
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-tui-skills-invalid-' })
        const installed = path.join(root, 'src', 'skills')
        const harness = path.join(root, 'src', 'harness')
        yield* fs.makeDirectory(installed, { recursive: true })
        yield* fs.makeDirectory(path.join(harness, '.claude', 'skills', 'README'), { recursive: true })
        yield* fs.writeFileString(
          path.join(harness, '.claude', 'skills', 'README', 'SKILL.md'),
          skillMd('Explain this repository to a newcomer.', '# Readme\n\nStart at the top.'),
        )

        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false }, skills: { enabled: false } } } })
        const inner = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [skillsPlugin({ installed, project: [], harnessHome: harness, expose: false })],
        })
        yield* Effect.addFinalizer(() => inner.close)
        const connection = recorded(inner, calls)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        // `/skills` lists it as an importable row, and the row itself already says why a copy cannot carry it.
        yield* term.type('/skills')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, seen => onRow(seen, 'import:claude:README'), 'the invalid import row')
        assert.include(opened.text, '+ README', 'the row is listed like any other candidate')
        assert.include(opened.text, 'claude · nothing to copy', 'and its status says a copy has nothing to take')
        yield* record('skills-invalid-row', opened)

        // `i` on it is refused on its first press, without asking to confirm, with the reason `skills.importable` gave.
        yield* term.type('i')
        const refusal = yield* frameMatching(frames, seen => refused(seen, 'cannot be imported'), 'the refusal of the invalid row')
        assert.isNull(refusal.model.overlay._tag === 'Screen' ? refusal.model.overlay.confirming : null, 'a refused import never arms')
        yield* record('skills-invalid-refused', refusal)
        assert.include(refusal.text, "claude's README cannot be imported", 'the refusal names the harness and the skill')
        assert.include(refusal.text, 'not a valid skill', 'the reason `skills.importable` gave is on screen')
        assert.include(refusal.text, 'nothing to copy', 'and its row still says a copy has nothing to take')
        assert.isTrue(onRow(refusal, 'import:claude:README'), 'the frame stays on the list, on that row')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'skills.import'),
          [],
          'the screen declines an input already classified invalid: skills.import was never sent',
        )
        assert.isFalse(yield* fs.exists(path.join(installed, 'README')), 'and nothing was copied')

        // Enter on that row does not invite an import either: it gives the same reason instead of "press i to import it".
        yield* term.press('return')
        const onEnter = yield* frameMatching(
          frames,
          seen => refused(seen, 'cannot be imported') && seen.model.overlay._tag === 'Screen',
          'the refusal on Enter',
        )
        assert.include(onEnter.text, 'not a valid skill')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'skills.get'),
          [],
          'showing an importable row sends nothing either',
        )
        yield* record('skills-invalid-enter', onEnter)

        // The same flow at a roomier size: the list and its refusal again, from a screen that was never refused.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => settled(seen) && seen.model.overlay._tag !== 'Screen', 'the closed screen')
        yield* term.resize(120, 40)
        yield* term.type('/skills')
        yield* term.press('return')
        const wideRow = yield* frameMatching(
          frames,
          seen => seen.model.width === 120 && onRow(seen, 'import:claude:README'),
          'the invalid import row at 120x40',
        )
        assert.include(wideRow.text, 'claude · nothing to copy')
        yield* record('skills-invalid-row-wide', wideRow)

        yield* term.type('i')
        const resized = yield* frameMatching(frames, seen => seen.model.width === 120 && refused(seen, 'cannot be imported'), 'the refusal at 120x40')
        assert.isNull(resized.model.overlay._tag === 'Screen' ? resized.model.overlay.confirming : null, 'a refused import never arms at 120x40')
        assert.include(resized.text, 'not a valid skill name', 'a wider terminal shows more of the reason, still on one line')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'skills.import'),
          [],
          'and the refusal at either size sends nothing',
        )
        yield* record('skills-invalid-refused-wide', resized)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop, with skills on a temp home: about 5 s here.
    30_000,
  )
})

describe('the skills screen on a valid candidate', () => {
  live(
    'still arms the import twice, and the copy runs on the second press',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-tui-skills-valid-' })
        const installed = path.join(root, 'src', 'skills')
        const harness = path.join(root, 'src', 'harness')
        yield* fs.makeDirectory(installed, { recursive: true })
        yield* fs.makeDirectory(path.join(harness, '.claude', 'skills', 'draft'), { recursive: true })
        yield* fs.writeFileString(
          path.join(harness, '.claude', 'skills', 'draft', 'SKILL.md'),
          skillMd('Draft a changelog entry.', '# Draft\n\nWrite the entry.'),
        )

        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false }, skills: { enabled: false } } } })
        const inner = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [skillsPlugin({ installed, project: [], harnessHome: harness, expose: false })],
        })
        yield* Effect.addFinalizer(() => inner.close)
        const connection = recorded(inner, calls)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        yield* term.type('/skills')
        yield* term.press('return')
        yield* frameMatching(frames, seen => onRow(seen, 'import:claude:draft'), 'the valid import row')

        // The two-press flow a valid candidate keeps: the first press asks, the second copies.
        yield* term.type('i')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'i',
          'the armed import',
        )
        assert.include(armed.text, 'press i again to run it · any other key cancels')
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'skills.import'),
          [],
          'the first press runs nothing',
        )

        yield* term.type('i')
        yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.some(row => row.key === 'skill:draft'),
          'the imported skill',
        )
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'skills.import').map(call => call.input),
          [{ source: 'claude', names: ['draft'], mode: 'copy' }],
          'the second press sends the copy',
        )
        assert.isTrue(yield* fs.exists(path.join(installed, 'draft', 'SKILL.md')), 'and the copy wrote the skill folder')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop, with skills on a temp home: about 5 s here.
    30_000,
  )
})
