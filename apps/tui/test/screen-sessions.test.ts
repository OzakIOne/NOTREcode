import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { sessionsPlugin } from '../../../plugins/sessions/src/plugin.ts'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { contributedScreens } from '../src/app/screens.gen.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBuiltins, threadScreenBuiltins } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Sessions screen (VISION 3.15, the TUI half): the archive of other harnesses' sessions. `/sessions` lists every
 * source (Claude Code, Codex, opencode, pi, DSH and notrecode's own threads) with whether it is on and how many sessions are
 * indexed, `e` turns a source's directory on after a second press, `r` reads its files, `/` searches the archive and
 * Enter shows one session; `i` imports it as a notrecode thread. Nothing is mocked: the real sessions plugin indexes the
 * fixture home's Codex rollout over SQLite, and the session files this test reads are the ones a Codex install writes.
 */

/** The thread screen; this file adds its own sessions plugin. */
const builtins = await loadedBuiltins(threadScreenBuiltins)

/**
 * Thread ids, session ages and the indexed-at stamp are minted per run: the snapshots keep the frame's shape, with those
 * folded to `<id>` and `<age>`. The fold keeps the cell span up to the next border, so the border stays put.
 */
const clean = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/(?:\d+[mhd] ago|[A-Z][a-z]{2} \d{1,2}(?:, \d{4})?)([^│]*?) *(?=│)/gu, (span, rest: string) => `<age>${rest}`.padEnd(span.length))

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const screenOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'sessions' ? seen.model.overlay : undefined)
const inScreen = (seen: Seen) => (screenOf(seen)?.rows.length ?? 0) > 0 && settled(seen)
const armed = (seen: Seen, key: string) => screenOf(seen)?.confirming?.action === key && settled(seen)
const shows = (seen: Seen, operation: string, text: string) =>
  seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && seen.text.includes(text) && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

/** A source's status as `sessions.sources` answers it: what the rows and the assertions below read. */
const Source = <Status extends { readonly source: string }>(sources: ReadonlyArray<Status>, source: string): Status | undefined =>
  sources.find(entry => entry.source === source)

const codexTitle = 'Add rate limiting to the login endpoint'

describe('the sessions screen', () => {
  live(
    'lists the sources, enables and indexes Codex after a second press, searches it and imports a session as a thread',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem

        // The screen is declared in the plugin's manifest, so the palette and `/sessions` list it before it opens.
        assert.include(
          contributedScreens.map(screen => screen.screen),
          'sessions',
          'the sessions plugin declares its screen',
        )

        // A whole user home holding every harness's session files: the plugin reads this one, never the real `~`.
        const sessionsHome = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tui-sessions-home-' })
        // Dated in a past year, so the row always prints the year and its end is cut at the same place.
        const { codex } = yield* writeFixtureHome(sessionsHome)
        yield* fs.writeFileString(codex, (yield* fs.readFileString(codex)).replaceAll('2026-11-21T', '2025-11-21T'))

        const home = yield* scratchHome(config)
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: [],
          // The plugin owns the archive; the runtime does not load it, so the test boots it as a person who installed it.
          plugins: [sessionsPlugin({ home: sessionsHome })],
          onlyBuiltins: builtins,
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, settled, 'the ready runtime')

        yield* term.type('/sessions')
        // The palette and the slash rows need the exposed operations, which arrive after the first frame.
        yield* frameMatching(frames, seen => seen.text.includes('/sessions') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const listed = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the sessions screen')
        assert.include(listed.text, 'Sessions · 6', 'every source is a row, enabled or not')
        assert.include(listed.text, '● notrecode threads', 'notrecode threads are the source this installation indexes already')
        assert.include(listed.text, '○ Claude Code', 'another tool is a row whether or not it is on')
        assert.include(listed.text, 'off · 0 sessions · e enables it', 'an off row names its count and the key that turns it on')
        assert.include(listed.text, 'on · 0 sessions · never indexed: r reads it', 'an unindexed source names the key that reads it')
        assert.include(listed.text, '[/] filter', 'the footer names the search line')
        yield* snapshot('sessions', listed)

        // The Codex row is the second: `e` arms, and the first press enables nothing.
        yield* term.press('down')
        yield* term.type('e')
        const armedFrame = yield* frameMatching(frames, seen => armed(seen, 'e'), 'the armed enable')
        assert.include(armedFrame.text, 'press e again to run it · any other key cancels', 'enabling a source asks first')
        // SAFETY: `sessions.sources` answers `{ sources: SourceStatus[] }`; this test reads Codex's own flag.
        const before = (yield* connection.invokeEncoded('sessions.sources', {})) as {
          readonly sources: ReadonlyArray<{ readonly source: string; readonly enabled: boolean }>
        }
        assert.strictEqual(Source(before.sources, 'codex')?.enabled, false, 'the first press enabled nothing')
        yield* snapshot('sessions-armed', armedFrame)

        // The second press turns Codex on: its row flips to `on`, still unindexed.
        yield* term.type('e')
        const enabled = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('● Codex'), 'the enabled Codex row')
        assert.include(enabled.text, 'on · 0 sessions · never indexed: r reads it', 'an enabled source still needs reading')
        // SAFETY: the same answer, read again: Codex is on and nothing of it is indexed yet.
        const after = (yield* connection.invokeEncoded('sessions.sources', {})) as {
          readonly sources: ReadonlyArray<{ readonly source: string; readonly enabled: boolean; readonly sessions: number }>
        }
        assert.strictEqual(Source(after.sources, 'codex')?.enabled, true, 'the second press enabled Codex')
        assert.strictEqual(Source(after.sources, 'codex')?.sessions, 0, 'enabling reads no file')

        // `r` reads the source's files: the one Codex rollout, and the compressed one it cannot read.
        yield* term.type('r')
        const indexed = yield* frameMatching(frames, seen => shows(seen, 'sessions.index', 'indexed'), 'the index report')
        assert.include(indexed.text, '1 scanned · 1 indexed', 'the one rollout in the fixture home was read')
        assert.include(indexed.text, '1 unsupported', 'the compressed rollout is reported, not read')
        yield* snapshot('sessions-index', indexed)

        // Esc closes the result back to the screen it came from: the Codex row now counts its session.
        yield* term.press('escape')
        const counted = yield* frameMatching(
          frames,
          seen => (screenOf(seen)?.rows.length ?? 0) > 0 && seen.text.includes('● Codex') && seen.text.includes('on · 1 session'),
          'the counted Codex row',
        )
        assert.include(counted.text, 'indexed ', 'the row says when it was read')

        // `/` searches the archive through sessions.search: the hits replace the sources while the line holds words.
        yield* term.type('/')
        yield* frameMatching(frames, seen => screenOf(seen)?.filtering === true, 'the search line')
        yield* term.type('rate limiting')
        const hits = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('◈ Add rate limiting'), 'the search hits')
        assert.include(hits.text, 'Sessions · 1', 'the one session that holds the words')
        assert.include(hits.text, 'Codex · api · ', 'a hit names its source and the project it ran in')
        assert.notInclude(hits.text, 'Claude Code · app', 'a disabled source contributes no hit')
        yield* snapshot('sessions-hits', hits)

        // The same hits at a wider terminal: both sizes are the recorded evidence.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('sessions-hits-wide', wide)
        yield* term.resize(80, 24)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the narrow frame again')

        // Enter keeps the narrowed rows; a second Enter shows the session as the operation returns it.
        yield* term.press('return')
        yield* frameMatching(frames, seen => screenOf(seen)?.filtering === false && inScreen(seen), 'the kept hits')
        yield* term.press('return')
        const shown = yield* frameMatching(frames, seen => shows(seen, 'sessions.show', codexTitle), 'the session')
        assert.include(shown.text, 'codex:codex-1', 'the header names the session the archive keys it by')
        assert.include(shown.text, 'Added a token bucket to the endpoint.', 'the messages read back from the raw file')
        assert.include(shown.text, '[2] tool: routes/login.ts', 'a tool result is a message of its own, as the operation returns it')
        yield* snapshot('sessions-show', shown)

        // `i` imports it: a second press, and a new thread named after the session. Esc closed the result back on the
        // sources (a screen reopened from a result starts on its own load), so the search is typed once more.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the sources after the result')
        yield* term.type('/')
        yield* frameMatching(frames, seen => screenOf(seen)?.filtering === true, 'the search line again')
        yield* term.type('rate limiting')
        const searched = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('◈ Add rate limiting'), 'the hits again')
        assert.include(searched.text, 'Codex · api · ', 'the hit still names the source and the project')
        yield* term.press('return')
        yield* frameMatching(frames, seen => screenOf(seen)?.filtering === false && inScreen(seen), 'the kept hits again')
        yield* term.type('i')
        const confirmed = yield* frameMatching(frames, seen => armed(seen, 'i'), 'the armed import')
        assert.include(confirmed.text, 'press i again to run it', 'importing writes a thread, so it asks first')
        yield* term.type('i')
        // The sidebar refreshes its thread list after the result renders: the recorded frame is the one that counts the new thread.
        const imported = yield* frameMatching(
          frames,
          seen => shows(seen, 'sessions.import', 'imported as thread ') && seen.text.includes('threads 1 '),
          'the imported thread',
        )
        assert.include(imported.text, 'imported as thread ', 'the result names the thread it made')
        assert.include(imported.text, 'Add rate limiting to', 'the thread is named after the session it came from')
        yield* snapshot('sessions-imported', imported)

        // The thread exists, and it is the one the import made: no second thread, no message in the composer's own.
        // SAFETY: `threads.list` answers `{ threads: Thread[] }`; this test counts them and reads each title.
        const threads = (yield* connection.invokeEncoded('threads.list', { limit: 20 })) as { readonly threads: ReadonlyArray<{ readonly title: string }> }
        assert.deepStrictEqual(
          threads.threads.map(thread => thread.title),
          [codexTitle],
          'importing the session made exactly one thread',
        )

        // Esc closes the result back on the screen, Esc again closes the screen: only then is ctrl+q a global key.
        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
