import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { codeIntelPlugin } from '@notrecode/code-intel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ShellJobs, Workspace, toolsCorePlugin } from '@notrecode/tools-core'
import { Effect, Fiber, FileSystem, Layer, Path, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching, settledFrame } from './screen-frames.ts'

/**
 * The Problems screen (work order S14, the TUI half of code-intel's panel): the language servers' answers about the files
 * the open thread wrote. `/problems` groups them by file with the severity glyph and `line:col`, `/` narrows to the paths
 * a person names and reads them again, and Enter reads the picked file whole. Nothing is mocked: the thread holds what
 * `fs.write` really answered (code-intel's finalizer runs on the write and attaches the server's `diagnostics`), the
 * language server is code-intel's own fixture, and the reads go through the `messages.list` and `code.diagnostics` the
 * CLI and the web panel call.
 */

await loadedBoot()

/** Thread ids and temporary paths are minted per run: the snapshots keep the frame's shape. */
const clean = (text: string) =>
  text
    .replace(/●/gu, ' ')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'problems' && seen.model.overlay.rows.length >= 1 && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Every built-in the TUI boots but the ones this session never needs or stands in for: the inbox badge, the landing
 * queue (it ships on and requires `workspace`, which requires `tools`), and `tools` itself, whose file and shell tools
 * this file mounts on a workspace of its own. */
const config = { plugins: { builtin: { inbox: { enabled: false }, 'integration-queue': { enabled: false }, tools: { enabled: false } } } }

/**
 * The file and shell tools with a workspace of their own: the SDK's connection carries neither `Workspace` nor `ShellJobs`,
 * which the `tools` entry provides at setup (`plugins/tools-core/src/tools-entry.ts`), and a test has no project
 * to resolve. Same wiring, one temporary root.
 */
const toolsIn = (root: string) => {
  const tools = toolsCorePlugin()
  return definePlugin({
    id: tools.id,
    version: tools.version,
    operations: tools.operations ?? [],
    setup: Effect.flatMap(Layer.build(Layer.mergeAll(Workspace.layer(root), ShellJobs.layer)), context => Effect.provide(tools.setup, context)),
  })
}

/** code-intel's own language-server fixture, run by this process's Node: it answers `BOOM` as an error and `warn` a warning. */
const fakeLsp = new URL('../../../plugins/code-intel/test/fixtures/fake-lsp.mjs', import.meta.url).pathname

const codeIntel = codeIntelPlugin({
  formatting: { enabled: false },
  servers: [{ language: 'typescript', extensions: ['.ts'], command: [globalThis.process.execPath, fakeLsp] }],
})

/** The turn that writes the three files, two of them with a problem, one clean. */
const writing = [
  {
    toolCalls: [
      { name: 'fs_write', params: { path: 'src/app.ts', content: 'const a = BOOM\nconst b = warn\n' } },
      { name: 'fs_write', params: { path: 'src/lib/util.ts', content: 'export const gone = BOOM\n' } },
      { name: 'fs_write', params: { path: 'src/clean.ts', content: 'export const ok = 1\n' } },
    ],
  },
  { text: ['Written.'] },
]

describe('the problems screen', () => {
  live(
    'lists the language servers’ answers for the thread’s files by file, narrows to a named path, and reads a file whole on Enter',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome(config)
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-problems-' })
        yield* fs.makeDirectory(path.join(root, 'src', 'lib'), { recursive: true })

        const connection = yield* bootedConnection({
          home,
          project: root,
          capabilities: ['models', 'agent-loop'],
          plugins: [toolsIn(root), codeIntel],
          scripted: writing,
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        // A thread is created by its first message: the turn writes the three files, the finalizer reads them.
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')
        yield* term.type('tighten the parser')
        yield* term.press('return')
        yield* frameMatching(frames, seen => seen.model.selected !== null && seen.text.includes('✓ done'), 'the settled turn')

        // `/problems` from the composer: the slash row, then the screen.
        yield* term.type('/problems')
        yield* frameMatching(frames, seen => seen.text.includes('/problems') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const shown = yield* settledFrame(frames, inScreen, 'the problems screen')
        assert.match(shown.text, /Problems · src\/app\.ts · 3/u, 'the screen names the file it is on and counts the problems the servers found')
        assert.include(shown.text, 'src/app.ts', 'a file groups its own problems')
        assert.include(shown.text, 'src/lib/util.ts', 'and so does the second one')
        assert.include(shown.text, '1:1', 'a row names where the problem is')
        assert.include(shown.text, 'boom here', 'and what the server said')
        assert.include(shown.text, '2:3', 'the warning of the same file sits below the error')
        assert.notInclude(shown.text, 'src/clean.ts', 'a file written clean is not a problem')
        yield* snapshot('problems', shown)

        // `/` narrows: the query names a path, and `code.diagnostics` reads it again through the same server.
        yield* term.type('/')
        yield* frameMatching(frames, seen => seen.text.includes('/') && seen.model.focus === 'composer', 'the filter line')
        yield* term.type('src/app.ts')
        const narrowed = yield* settledFrame(
          frames,
          seen =>
            seen.model.overlay._tag === 'Screen' &&
            seen.model.overlay.query.text === 'src/app.ts' &&
            // The two problems the server publishes for that file: the load's three rows are what the read replaces.
            seen.model.overlay.rows.length === 2,
          'the narrowed read',
        )
        assert.include(narrowed.text, 'src/app.ts', 'the row names the file that was read')
        assert.include(narrowed.text, 'boom here', 'and the problem the server published for it')
        // The transcript above the screen still shows the write that made that file: the claim is about the screen's rows.
        const narrowedRows = narrowed.model.overlay._tag === 'Screen' ? narrowed.model.overlay.rows : []
        assert.notInclude(narrowedRows.map(row => `${row.label} ${row.detail}`).join('\n'), 'src/lib/util.ts', 'a file the query does not name is not read')
        yield* snapshot('problems-filtered', narrowed)

        // Enter first keeps the query (the filter line owns the key while it is open), then runs the picked row.
        yield* term.press('return')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'Screen' && !seen.model.overlay.filtering, 'the query kept')
        yield* term.press('return')
        const read = yield* settledFrame(frames, seen => shows(seen, 'code.diagnostics'), 'the live read of one file')
        assert.include(read.text, 'src/app.ts:1:1 error boom here', 'the message is whole, with its file and position')
        assert.include(read.text, 'src/app.ts:2:3 warning warning here', 'and so is the second one')
        yield* snapshot('problems-read', read)

        // The same rows at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the result')
        yield* term.resize(120, 40)
        const wide = yield* settledFrame(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('problems-wide', wide)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )

  live(
    'says so when the servers found nothing, and names the setup step a silent run needs',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome(config)
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-problems-quiet-' })
        yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })

        // Its one write comes back clean, so the screen has a file and nothing to report in it.
        const connection = yield* bootedConnection({
          home,
          project: root,
          capabilities: ['models', 'agent-loop'],
          plugins: [toolsIn(root), codeIntel],
          scripted: [{ toolCalls: [{ name: 'fs_write', params: { path: 'src/clean.ts', content: 'export const ok = 1\n' } }] }, { text: ['Clean.'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')
        yield* term.type('a quiet one')
        yield* term.press('return')
        yield* frameMatching(frames, seen => seen.model.selected !== null && seen.text.includes('✓ done'), 'the settled turn')

        yield* term.type('/problems')
        yield* frameMatching(frames, seen => seen.text.includes('/problems') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const shown = yield* settledFrame(frames, inScreen, 'the problems screen')
        assert.include(shown.text, 'no problems', 'an empty list says so')
        assert.include(shown.text, 'servers found none', 'and what the servers answered')
        yield* snapshot('problems-empty', shown)

        // A key on that row refuses in a sentence instead of reading a file nothing named.
        yield* term.press('return')
        const refused = yield* settledFrame(frames, seen => seen.text.includes('nothing to read yet'), 'the refusal')
        assert.include(refused.text, 'notre code diagnostics', 'the refusal names the next step')
        yield* snapshot('problems-empty-key', refused)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
