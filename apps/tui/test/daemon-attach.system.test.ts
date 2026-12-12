import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { sharedServerSlots } from '../../cli/src/shared-server/attach.ts'
import type { ServerInfo } from '../../cli/src/shared-server/server-plugin.ts'
import { spawnPty, type PtySession } from '../../cli/test/pty.ts'
import { daemonKnobs, eventually, readServer, spawnDaemon, type ServerSlot } from '../../cli/test/shared-server.ts'

/**
 * `mao tui` through a real daemon attach: this installation's own shared server is still `local` to the person at the
 * terminal, and only a server they chose (`--url`) is `remote` (VISION V281, plans/03-harness.md §2.11). The label used
 * to come from the transport (`connection.channel`), so every attach to the installation's own daemon said `remote`
 * (fix `01eb5e4a`); no test could see that, because none drove a spawned daemon from a terminal. Nothing here reads a
 * fixture: one `mao server run` per home, one pty per label, and the daemon's own `server.info` says whether the
 * terminal attached rather than quietly booting an in-process kernel.
 */

/** A daemon on one home, stopped by this test and no one else: its pid is its process group's. */
const daemon = (home: string) =>
  Effect.acquireRelease(spawnDaemon({ home, env: daemonKnobs, stdin: 'ignore' }), handle =>
    handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
  )

/** One `mao tui` in a pty on `home`, killed with its wrapper if the test ends before it quits. */
const terminal = (options: {
  readonly home: string
  readonly project: string
  readonly pidFile: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}) =>
  Effect.acquireRelease(
    spawnPty({
      args: options.args,
      cwd: options.project,
      // The daemon's own idle windows, so neither of them unloads the project under the terminal; `NO_COLOR` keeps the
      // status line plain text and the pty is the only terminal here.
      env: {
        HOME: options.home,
        NOTRECODE_HOME: options.home,
        PATH: globalThis.process?.env?.PATH ?? '/usr/bin:/bin',
        TERM: 'xterm-256color',
        NO_COLOR: '1',
        ...daemonKnobs,
        ...options.env,
      },
      pidFile: options.pidFile,
    }),
    session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
  )

/** `?1049h` / `?1049l`: the alternate screen the TUI takes on entry and gives back on the way out. */
const alternateScreenOn = '\u001b[?1049h'
const alternateScreenOff = '\u001b[?1049l'

/** A daemon's own answer at its own address, once it has one: what tells an attach from the same screen drawn locally. */
const serving = (options: { readonly url: string; readonly token: string }) =>
  sharedServerSlots.daemonInfo({ url: options.url, token: options.token }).pipe(Effect.map(Option.getOrUndefined))

/** Waits until the daemon answers `server.info`, so the terminal's own 2 s probe finds a warm server, not a booting one. */
const servingAt = (options: { readonly url: string; readonly token: string }, what: string) =>
  eventually(serving(options), `${what}: the daemon never answered server.info`, '60 seconds')

/** Waits for the terminal's own session on the daemon, so the label is read from an attach rather than a fallback. */
const attachedTo = (options: { readonly url: string; readonly token: string; readonly pid: number }, what: string) =>
  eventually(
    serving(options).pipe(Effect.map(info => (info !== undefined && info.pid === options.pid && info.sessions > 0 ? info : undefined))),
    `${what}: the terminal never opened a session on the daemon it was pointed at`,
    '60 seconds',
  )

/** The label the status line shows; on a miss the pty text names what it drew instead. */
const waitForLabel = (session: PtySession, label: 'local' | 'remote', what: string) =>
  session.waitFor(` ${label} `, `${what}: the status line never said ${label}`)

/** One daemon that answers `server.info` and publishes its slot: the server a terminal may attach to. */
const started = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const handle = yield* daemon(home)
    const slot: ServerSlot = yield* eventually(readServer(home), 'the shared server wrote no server.json', '60 seconds')
    const token = (yield* fs.readFileString(path.join(slot.directory, 'token'))).trim()
    const info: ServerInfo = yield* servingAt({ url: slot.file.url, token }, 'the daemon this test started')
    assert.strictEqual(info.pid, handle.pid, 'the slot belongs to the daemon this test spawned, not to another one')
    assert.strictEqual(info.sessions, 0, 'no terminal has attached yet')
    return { handle, slot, token, info }
  })

/** Ctrl+Q: the TUI quits, and the terminal it took comes back before the process ends. */
const quit = (session: PtySession) =>
  Effect.gen(function* () {
    yield* session.type('\u0011')
    yield* session.waitFor(alternateScreenOff, 'quitting never gave the alternate screen back')
    const exit = yield* session.exitWithin('20 seconds')
    assert.isTrue(Option.isSome(exit), 'the terminal kept running after Ctrl+Q')
    const text = yield* session.text()
    const on = text.indexOf(alternateScreenOn)
    assert.isAtLeast(on, 0, 'the TUI never entered the alternate screen')
    assert.isAbove(text.lastIndexOf(alternateScreenOff), on, 'the alternate screen was not left after it was entered')
  })

/**
 * What the terminal draws once it is up: the attach it made, and the label the status line shows. The fallback is the
 * one thing that would make the label meaningless — an in-process kernel says `local` for a TUI that never attached —
 * so it fails here by name, not by a label that happens to match.
 */
const drewAttached = (options: {
  readonly session: PtySession
  readonly label: 'local' | 'remote'
  readonly url: string
  readonly token: string
  readonly pid: number
  readonly what: string
}) =>
  Effect.gen(function* () {
    yield* options.session.waitFor(alternateScreenOn, `${options.what}: mao tui never entered the alternate screen`)
    const shown = yield* options.session.text()
    assert.notInclude(shown, 'shared server unavailable', `${options.what}: the terminal booted its own kernel instead of attaching`)
    yield* waitForLabel(options.session, options.label, options.what)
    yield* attachedTo({ url: options.url, token: options.token, pid: options.pid }, options.what)
  })

describe('mao tui through a daemon attach', () => {
  it.live(
    'says local through its own daemon, remote through an explicitly chosen one, and gives the terminal back',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Canonical, so the project the daemon boots is the path it lists in `server.info` (macOS temp is a symlink).
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-tui-daemon-' }))
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        const elsewhere = path.join(root, 'elsewhere')
        for (const directory of [home, project, elsewhere]) yield* fs.makeDirectory(directory, { recursive: true })

        const mine = yield* started(home)
        const local = yield* terminal({ home, project, pidFile: path.join(root, 'local.pid'), args: ['tui'] })
        yield* drewAttached({
          session: local,
          label: 'local',
          url: mine.slot.file.url,
          token: mine.token,
          pid: mine.handle.pid,
          what: 'the own-daemon terminal',
        })
        yield* quit(local)

        // A second installation, chosen by hand: `--url` is a server the user picked, so the status line says remote —
        // from the same home, which is what proves the label follows the choice and not the server.
        const other = yield* started(elsewhere)
        assert.notStrictEqual(other.handle.pid, mine.handle.pid, 'the second server is a different daemon')
        const remote = yield* terminal({
          home,
          project,
          pidFile: path.join(root, 'remote.pid'),
          args: ['tui', '--url', other.slot.file.url],
          env: { NOTRECODE_TOKEN: other.token },
        })
        yield* drewAttached({
          session: remote,
          label: 'remote',
          url: other.slot.file.url,
          token: other.token,
          pid: other.handle.pid,
          what: 'the --url terminal',
        })
        yield* quit(remote)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two daemons, each booting a project runtime on its first attach, and two terminals: 2.7 s per boot on an idle
    // machine, past this on a loaded one.
    180_000,
  )
})
