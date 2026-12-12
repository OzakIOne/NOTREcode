import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { type PtySession, spawnPty } from './pty.ts'
import { daemonKnobs, eventually, killDaemons, platform, readServer } from './shared-server.ts'

/**
 * `mao tui` used to start its loop only once a runtime answered: the in-process path booted a kernel first, the shared
 * path waited for a daemon to spawn and attach, so the painted first frame sat there ignoring keys for one to three
 * seconds. The loop now starts on a connection that resolves later. A plugin module that never finishes evaluating holds
 * the boot open, so a key the loop draws can only come from a loop that did not wait for it. These are orderings, not
 * timings.
 */

/** A plugin file whose import never settles, so the boot that resolves plugins never answers. */
const hold = 'await new Promise(() => {})\nexport default {}\n'

const alternateScreen = '\u001b[?1049h'
const shellScreen = '\u001b[?1049l'

/**
 * The typed word inside one synchronized paint: drawn by the loop. Before the loop puts the terminal in raw mode, the pty
 * itself echoes what is typed, outside any paint, so the word alone proves nothing.
 */
const drawnByTheLoop = (seen: string) =>
  seen
    .split('\u001b[?2026h')
    .slice(1)
    .some(paint => paint.includes('\u001b[?2026l') && paint.split('\u001b[?2026l')[0]?.includes('ttiquartz') === true)

const waitForDrawnKey = (terminal: PtySession, what: string) =>
  Effect.gen(function* () {
    const found = yield* terminal
      .text()
      .pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: drawnByTheLoop }), Effect.timeoutOption('20 seconds'))
    if (Option.isNone(found)) return yield* Effect.fail(new Error(`${what}; saw: ${JSON.stringify((yield* terminal.text()).slice(-1500))}`))
  })

/** A scratch home inside the package, so a plugin file's bare imports resolve from this package's node_modules. */
const scratchHome = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const runtime = path.join(import.meta.dirname, '..', '.runtime')
    yield* fs.makeDirectory(runtime, { recursive: true })
    const home = yield* fs.makeTempDirectoryScoped({ directory: runtime, prefix: `${name}-` })
    yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
    return home
  })

const openTui = (options: { readonly home: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* Effect.acquireRelease(
      spawnPty({
        args: ['tui', '--color', 'none'],
        cwd: options.home,
        env: {
          HOME: options.home,
          NOTRECODE_HOME: options.home,
          NOTRECODE_PROJECT: options.home,
          TERM: 'xterm-256color',
          PATH: globalThis.process?.env?.PATH ?? '/usr/bin:/bin',
          ...options.env,
        },
        pidFile: path.join(options.home, 'tui.pid'),
      }),
      session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
    )
  })

describe('mao tui runs its loop before a runtime answers', () => {
  it.live(
    'in-process: a typed key is drawn while a plugin still holds the boot',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome('loop-in-process')
        yield* fs.writeFileString(path.join(home, 'plugins', 'hold.plugin.ts'), hold)
        const terminal = yield* openTui({ home, env: { NOTRECODE_SHARED_SERVER: 'off' } })
        yield* terminal.waitFor(alternateScreen, '`mao tui` drew no frame', '20 seconds')
        yield* terminal.type('ttiquartz')
        yield* waitForDrawnKey(terminal, 'the TUI drew no key while its boot was held: the loop must not wait for the kernel')
        // Leaving while the boot is still held: the loop's scope interrupts the boot, and the shell gets its screen back.
        yield* terminal.type('\u0011')
        yield* terminal.waitFor(shellScreen, 'ctrl+q during a held boot did not hand the terminal its screen back', '10 seconds')
        const left = yield* terminal.exitWithin('10 seconds')
        assert.isTrue(Option.isSome(left), 'the TUI was still running 10 s after ctrl+q while its boot was held')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // One PTY `mao tui` whose boot is held open, and the 20 s windows its frame and its key have to appear in.
    120_000,
  )

  it.live(
    'shared server: a typed key is drawn while the daemon still holds the project boot',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome('loop-shared')
        yield* fs.writeFileString(path.join(home, 'plugins', 'hold.plugin.ts'), hold)
        // The daemon this start spawns outlives the terminal: stop it by the pid its own server.json names, red run or green.
        yield* Effect.addFinalizer(() =>
          eventually(readServer(home), 'no server.json', '10 seconds').pipe(
            Effect.flatMap(slot => killDaemons([slot.file.pid])),
            Effect.ignore,
          ),
        )
        const terminal = yield* openTui({ home, env: { NOTRECODE_SHARED_SERVER: 'auto', ...daemonKnobs } })
        yield* terminal.waitFor(alternateScreen, '`mao tui` drew no frame', '20 seconds')
        yield* terminal.type('ttiquartz')
        yield* waitForDrawnKey(terminal, 'the TUI drew no key before the shared server attached it: the loop must not wait for the daemon')
        yield* eventually(readServer(home), 'the TUI never started the shared server', '30 seconds')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // One PTY `mao tui` and the daemon it spawns, whose project boot is held open.
    120_000,
  )

  it.live(
    'a session leaves its thread list for the next first frame',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome('loop-remember')
        const terminal = yield* openTui({ home, env: { NOTRECODE_SHARED_SERVER: 'off' } })
        const cache = path.join(home, 'tui', 'first-frame.json')
        // Written once the kernel answered with the (empty) list: a signal on disk, polled, never a fixed sleep.
        const written = yield* fs
          .exists(cache)
          .pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: exists => exists }), Effect.timeoutOption('30 seconds'))
        assert.isTrue(Option.isSome(written), '`mao tui` never wrote <home>/tui/first-frame.json once its kernel answered')
        yield* terminal.type('\u0011')
        yield* terminal.waitFor(shellScreen, 'leaving the TUI did not hand the terminal its screen back', '10 seconds')
        const left = yield* terminal.exitWithin('10 seconds')
        assert.isTrue(Option.isSome(left), 'the TUI was still running 10 s after ctrl+q')
        assert.include(yield* fs.readFileString(cache), '"threads":[]')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    120_000,
  )

  it.live(
    'a boot that fails leaves the loop, and its hint is printed on the shell screen',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome('loop-failed')
        yield* fs.writeFileString(path.join(home, 'config.json'), '{ "server": "not a server" }')
        const terminal = yield* openTui({ home, env: { NOTRECODE_SHARED_SERVER: 'off' } })
        const left = yield* terminal.exitWithin('30 seconds')
        assert.isTrue(Option.isSome(left), 'a TUI whose boot failed kept running')
        const text = yield* terminal.text()
        // One exit from the alternate screen after the last entry: a second would put the cursor back over the hint.
        const afterLoop = text.slice(text.lastIndexOf(alternateScreen))
        assert.strictEqual(afterLoop.split(shellScreen).length - 1, 1, 'the alternate screen was left more than once')
        const after = afterLoop.slice(afterLoop.indexOf(shellScreen))
        assert.include(after, 'Expected object', 'the config error was not printed after the TUI gave the screen back')
        assert.include(after, 'hint:', 'the boot failure printed no hint after the TUI gave the screen back')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    120_000,
  )
})
