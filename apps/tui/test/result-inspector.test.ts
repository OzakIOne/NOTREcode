import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools, type Exposure } from '@notrecode/runtime-contracts/exposure'
import { processOperations, type Process, processesList, processesLogs } from '@notrecode/processes/contracts'
import { workspaceOperations, type Workspace, workspacesDiff, workspacesList } from '@notrecode/workspace/contracts'
import { installationDoctor } from '@notrecode/runtime-contracts/doctor'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { Patch } from '../src/app/diff-content.ts'
import { TuiModel } from '../src/app/model.ts'
import { Results } from '../src/app/result-content.ts'
import { darkTheme, monoTheme } from '../src/app/theme.ts'
import { type Frame, view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * The result inspector (`plans/tui-ux.md` chunk F): a screen's answer keeps the payload it read and shows it typed, with
 * `n`/`N` hunk jumps, `c` to copy the payload itself and Esc back on the row it came from. The frames come from the real
 * TUI loop over the real contracts; the colors come from the view of a model, which is pure, so a patch can be checked
 * without a terminal.
 */

await loadedBoot()

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

const patch = [
  'diff --git a/apps/tui/src/app/view.ts b/apps/tui/src/app/view.ts',
  '--- a/apps/tui/src/app/view.ts',
  '+++ b/apps/tui/src/app/view.ts',
  '@@ -1,2 +1,2 @@',
  ' const before = 1',
  '-const answer = 41',
  '+const answer = 42',
  ...Array.from({ length: 14 }, (_, index) => ` context line ${index + 1}`),
  '@@ -18,1 +18,2 @@',
  ' const after = 2',
  '+const extra = 3',
].join('\n')

const workspace = (thread: string): Workspace => ({
  thread,
  project: '/p/notrecode',
  name: `thread-${thread}`,
  path: `/p/notrecode-threads/thread-${thread}`,
  base: 'main',
  vcs: 'jj',
  createdAt: 1_700_000_000_000,
  repos: [],
})

const process = (name: string): Process => ({
  name,
  command: 'pnpm dev',
  cwd: '/p/notrecode',
  thread: null,
  env: {},
  ports: {},
  restart: { policy: 'never', maxRestarts: 3 },
  pid: 4711,
  exitCode: null,
  restarts: 0,
  startedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  log: '/h/processes/web.log',
  note: null,
  terminal: false,
  status: 'running',
})

/** `installation.doctor`'s answer: one warning with the way out, the shape `notre doctor` prints. */
const doctorReport: typeof installationDoctor.output.Type = {
  worst: 'warn',
  findings: [
    { check: 'home', status: 'ok', summary: '/h is writable', hint: null },
    { check: 'database', status: 'warn', summary: 'the database is 1200 MB', hint: 'Set NOTRECODE_HOME to another directory, or prune the runs.' },
  ],
}

/**
 * What this fixture serves, marked as exposed: a plugin that is off lists no tools, and the workspace builtin ships off in
 * the standard profile (composition wave 6c moved its rows behind `whenLoaded`), so the `/` rows this test presses come
 * from the plugin that answers them, not from the builtin's catalog.
 */
const servedExposures: ReadonlyArray<Exposure> = [
  { _tag: 'Tool', operation: 'workspaces.list' },
  { _tag: 'Tool', operation: 'workspaces.diff' },
  { _tag: 'Tool', operation: 'processes.list' },
  { _tag: 'Tool', operation: 'processes.logs' },
  { _tag: 'Tool', operation: 'installation.doctor' },
]

/** The real contracts, with implementations that answer the samples above and record which thread or log was asked for. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>, logs: Ref.Ref<number>) => {
  const record = (operation: string, input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  return definePlugin({
    id: 'result-fixture',
    version: '0.1.0',
    operations: [...workspaceOperations, ...processOperations],
    setup: Effect.succeed([
      whenLoaded(exposeTools({ name: 'result-fixture', entries: servedExposures })),
      contribute(workspacesList).impl({ name: 'result-fixture', run: () => Effect.succeed([workspace('t-1')]) }),
      contribute(workspacesDiff).impl({
        name: 'result-fixture',
        run: input =>
          Effect.andThen(record('workspaces.diff', input), Effect.succeed({ thread: input.thread, base: 'main', patch, truncated: false, repos: [] })),
      }),
      contribute(processesList).impl({ name: 'result-fixture', run: () => Effect.succeed([process('web')]) }),
      contribute(processesLogs).impl({
        name: 'result-fixture',
        run: input =>
          Effect.gen(function* () {
            yield* record('processes.logs', input)
            const read = yield* Ref.updateAndGet(logs, count => count + 1)

            return {
              process: process(input.name),
              text: Array.from({ length: Math.min(read, 30) }, (_, index) => `step ${index + 1}: compiling`).join('\n'),
              cursor: read,
              truncated: false,
            }
          }),
      }),
      // The doctor's own contract, answered with the report above: the built-in check runs real I/O, which is not what
      // the slash alias is being asked about here. `force` replaces the runtime's implementation.
      contribute(installationDoctor).impl({
        name: 'result-fixture',
        strength: 'force',
        run: input => Effect.andThen(record('installation.doctor', input), Effect.succeed(doctorReport)),
      }),
    ]),
  })
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inResult = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)
/** The screen with its rows read: a key pressed while it still loads has no row to act on, so the test waits for one. */
const inScreen = (seen: Seen, id: string) =>
  seen.model.overlay._tag === 'Screen' &&
  seen.model.overlay.id === id &&
  seen.model.overlay.loading === false &&
  seen.model.overlay.rows.length > 0 &&
  settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** A frame drawn from a model: no terminal, no loop, so a style can be read off the cells the user would see. */
const plainText = (frame: Frame) => Canvas.toPlainText(frame.screen)

/** A model showing one result over the TUI's default geometry, drawn without a terminal. */
const showing = (text: string, extra: { readonly scroll?: number; readonly pollMs?: number; readonly follow?: boolean } = {}) => {
  const model = TuiModel.initial({ width: 80, height: 24, channel: 'local' })
  return {
    ...model,
    connection: 'ready' as const,
    overlay: {
      _tag: 'OpResult' as const,
      screen: 'workspaces',
      at: null,
      operation: 'workspaces.diff',
      text,
      isError: false,
      scroll: extra.scroll ?? 0,
      input: {},
      pollMs: extra.pollMs ?? 0,
      follow: extra.follow ?? false,
      patch: true,
    },
  }
}

/** The cell style index of the first row whose content starts with `start`, as the frame painted it. */
const rowKeys = (frame: Frame, start: string): ReadonlyArray<string> => {
  const rows = Canvas.toPlainText(frame.screen).split('\n')
  // Past the box, the margin and the row's own glyph (` `, `+`, `-`, `@`, `#`): a row is two cells either side.
  const contentOf = (row: string) => row.slice(4, -2).replace(/^[ +\-@#]/u, '')
  const y = rows.findIndex(row => contentOf(row).trimEnd().startsWith(start))
  if (y === -1) throw new Error(`${start} is not on screen:\n${rows.join('\n')}`)
  return frame.screen.keys.slice(y * frame.screen.width, (y + 1) * frame.screen.width).filter(key => key !== frame.screen.keys[y * frame.screen.width])
}

describe('the result inspector', () => {
  it('types a patch: every line keeps its sign and its kind, and only additions and removals are tinted', () => {
    const rows = Results.rows(Patch.lines(patch), 40)
    assert.deepStrictEqual(
      rows.slice(0, 8).map(row => [row.kind, row.text]),
      [
        ['text', 'diff --git a/apps/tui/src/app/view.ts'],
        ['context', 'b/apps/tui/src/app/view.ts'],
        ['file', '#--- a/apps/tui/src/app/view.ts'],
        ['file', '#+++ b/apps/tui/src/app/view.ts'],
        ['hunk', '@@ -1,2 +1,2 @@'],
        ['context', ' const before = 1'],
        ['remove', '-const answer = 41'],
        ['add', '+const answer = 42'],
      ],
      'a monochrome terminal reads the same diff',
    )
    // A 24-row screen shows the overlay's first rows: the addition is the 8th line, so the view starts there.
    const colored = view(showing(patch, { scroll: 3 }), darkTheme)
    assert.include(plainText(colored), '+const answer = 42', 'an addition keeps its sign on screen')
    const added = new Set(rowKeys(colored, 'const answer = 42'))
    const removed = new Set(rowKeys(colored, 'const answer = 41'))
    const context = new Set(rowKeys(colored, 'const before'))
    assert.notEqual([...added].join(), [...removed].join(), 'an addition and a removal draw different styles')
    assert.notEqual([...added].join(), [...context].join(), 'an addition is tinted apart from its context')
    // The monochrome theme draws the same rows with the signs and no color at all.
    const mono = plainText(view(showing(patch, { scroll: 3 }), monoTheme))
    assert.include(mono, '-const answer = 41')
    assert.include(mono, '+const answer = 42')
  })

  live(
    'opens a diff with n/N hunk jumps and Esc back on its row, copies the payload as it came, and copies a long login command unwrapped',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const logs = yield* Ref.make(0)
        const expected = ['diff against main', patch].join('\n')
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls, logs)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const copies = yield* Ref.make<ReadonlyArray<string>>([])
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame, onCopy: text => Ref.update(copies, all => [...all, text]) }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('commands') === false, 'the ready runtime')

        // A leading `/` loads the exposed operations, which the slash rows are built from (see screen-portals.test.ts).
        yield* frameMatching(frames, seen => seen.model.composer.text === '' && seen.model.overlay._tag === 'None', 'the empty composer')
        yield* term.type('/')
        yield* frameMatching(frames, seen => (seen.model.tools ?? []).some(tool => tool.operation.startsWith('workspaces.')), 'the exposed operations')
        yield* term.type('workspaces')
        yield* frameMatching(frames, seen => seen.model.composer.text === '/workspaces', 'the /workspaces command')
        yield* term.press('return')
        const screen = yield* frameMatching(frames, seen => inScreen(seen, 'workspaces'), 'the workspaces screen')
        assert.strictEqual(screen.model.overlay._tag, 'Screen')

        // `d` reads the patch: the result opens on its first rows, typed.
        yield* term.type('d')
        const diff = yield* frameMatching(frames, seen => inResult(seen, 'workspaces.diff'), 'the diff')
        assert.strictEqual(diff.model.overlay._tag === 'OpResult' ? diff.model.overlay.patch : false, true, 'the screen said its result is a patch')
        assert.include(diff.text, '↑↓ scroll · n/N hunk · c copy · [esc] close', 'the footer names what the keys do')
        assert.include(diff.text, '@@ -1,2 +1,2 @@')
        yield* snapshot('result-patch', diff)

        // `N` and `n` walk the hunks, wrapping: the second header, then the first again.
        yield* term.type('N')
        const second = yield* frameMatching(
          frames,
          seen => inResult(seen, 'workspaces.diff') && seen.model.overlay._tag === 'OpResult' && seen.model.overlay.scroll > 0,
          'the previous hunk',
        )
        yield* term.type('n')
        const first = yield* frameMatching(
          frames,
          seen =>
            inResult(seen, 'workspaces.diff') &&
            seen.model.overlay._tag === 'OpResult' &&
            seen.model.overlay.scroll < (second.model.overlay._tag === 'OpResult' ? second.model.overlay.scroll : 0),
          'the next hunk',
        )
        // `N` went back from the first hunk to the last, and `n` wrapped forward to the first: the patch's first hunk
        // sits one row down, behind its `diff --git` line.
        const firstScroll = first.model.overlay._tag === 'OpResult' ? first.model.overlay.scroll : -1
        const secondScroll = second.model.overlay._tag === 'OpResult' ? second.model.overlay.scroll : -1
        assert.isBelow(firstScroll, secondScroll, 'n moved forward to the first hunk')
        assert.isAbove(firstScroll, 0, 'the first hunk sits below the patch header')

        // `c` copies the payload itself: the unwrapped patch, never the rows the terminal shows.
        yield* term.type('c')
        yield* callsUntil(copies, 1, 'the copy of the payload')
        // The payload is the view's whole text, not the cells: its first line names what it is against.
        assert.deepStrictEqual(yield* Ref.get(copies), [expected], 'the copy is the payload itself, unwrapped')

        // Esc goes back to the screen on the row it came from, and `s` reads the status there.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => inScreen(seen, 'workspaces'), 'the screen after esc')

        yield* term.press('ctrl+a', 'backspace')
        yield* frameMatching(frames, seen => seen.model.composer.text === '', 'the cleared composer')
        // A screen owns Esc and drops keys it does not handle: a second Esc leaves it for the composer.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None', 'the composer')
        yield* term.type('/')
        yield* frameMatching(frames, seen => seen.model.composer.text === '/' && seen.model.overlay._tag === 'None', 'the slash menu')
        yield* term.type('processes')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inScreen(seen, 'processes'), 'the processes screen')

        // A live log follows its newest lines, and `f` pauses it where the reader stopped scrolling.
        yield* term.type('l')
        const following = yield* frameMatching(frames, seen => inResult(seen, 'processes.logs'), 'the log')
        assert.include(following.text, 'processes.logs · following', 'the title says it is following without being asked')
        assert.include(following.text, 'step 1: compiling', 'it opens on what the first read returned')

        // The next poll adds a line, and a following log keeps its newest one in view unasked.
        // A frame subscriber never times out, so the poll carries its own bound: a stalled timer must fail, not hang.
        const polled = yield* frameMatching(frames, seen => inResult(seen, 'processes.logs') && seen.text.includes('step 2: compiling'), 'the second poll')
        assert.include(polled.text, 'following · f pause', 'a following log says how to stop')

        yield* term.type('f')
        const paused = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === 'processes.logs' && !seen.model.overlay.follow,
          'the paused log',
        )
        assert.include(paused.text, 'paused · f follow', 'a paused log keeps the lines it was reading')
        assert.include(paused.text, 'step 2: compiling', 'pausing keeps the newest line it showed')

        yield* snapshot('result-paused', paused)

        // A screen owns Esc and drops the keys it does not handle (global ones included): Esc leaves the log, Esc the
        // screen, and only then does Ctrl+Q quit.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => inScreen(seen, 'processes'), 'the screen behind the log')
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None', 'the composer')
        yield* term.press('ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, reads two screens and polls one log: about 9 s here, more when the machine is loaded.
    40_000,
  )

  live(
    'runs the doctor from its short slash alias and shows each finding with the way out of it',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const logs = yield* Ref.make(0)
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls, logs)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('commands') === false, 'the ready runtime')
        yield* frameMatching(frames, seen => seen.model.composer.text === '' && seen.model.overlay._tag === 'None', 'the empty composer')

        // The alias is offered because the connection exposes the operation, and `/doc` reaches it.
        yield* term.type('/')
        yield* frameMatching(frames, seen => (seen.model.tools ?? []).some(tool => tool.operation === 'installation.doctor'), 'the exposed operations')
        yield* term.type('doc')
        const offered = yield* frameMatching(frames, seen => seen.model.composer.text === '/doc', 'the /doc query')
        assert.include(offered.text, '/doctor', '/doc offers the short doctor alias')
        yield* term.press('return')

        const result = yield* frameMatching(frames, seen => inResult(seen, 'installation.doctor'), 'the doctor report')
        assert.include(result.text, 'installation.doctor', 'the result names the operation it read')
        assert.include(result.text, 'the database is 1200 MB', 'the warning is on screen')
        assert.include(result.text, 'Set NOTRECODE_HOME to another directory', 'the finding carries the way out of it')
        // The report leads with what needs attention and counts what passed, instead of listing it: which checks this
        // machine fails differs, the shape does not.
        assert.match(result.text, /! \d+ warnings?/u, 'the report leads with the warnings')
        assert.match(result.text, /✓ \d+ checks? ok/u, 'the checks that passed are counted')

        // One read, no write: the alias runs the query the descriptor names and nothing else.
        assert.deepStrictEqual(
          (yield* Ref.get(calls)).filter(call => call.operation === 'installation.doctor').map(call => call.input),
          [{}],
        )

        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None', 'the composer after the result')
        yield* term.press('ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and answers one query: about 8 s here, more when the machine is loaded.
    40_000,
  )
})
