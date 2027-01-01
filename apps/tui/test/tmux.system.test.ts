import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Duration, Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { eventually } from '../../cli/test/shared-server.ts'

/**
 * `notre tui` in a real terminal multiplexer (plans/17 ledger T-TUI1 and T-TUI4): one `tmux` server of this test's own, two
 * panes on two scratch homes at 80x24 and 200x50, keys and mouse reports sent the way a terminal sends them, and the
 * terminal read back after Ctrl+Q. `daemon-attach.system.test.ts` proves the pty; this proves the layer a person actually
 * runs the TUI in, where tmux owns the pty, the size and the mouse and hands all three to the application.
 *
 * Nothing is a fixture: the TUI is this checkout's `notre`, its kernel boots from sources behind the pane, and the model is
 * `NOTRECODE_SCRIPTED_MODEL` (the production model path, no tokens). Frames are asserted, never time: each step waits for
 * the text the frame drew, so a loaded machine costs a longer wait, not a flake.
 */

/** The CLI a pane runs: sources, so a test needs no build (the pty test spawns the same file). */
const cli = `${import.meta.dirname}/../../cli/src/main.ts`

/** Frames are evidence (golden rule 9): written only with `NOTRECODE_SCREENSHOTS=1`, so a run never rewrites them. */
const recording = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** One line per row, so a wheel shows which rows are in view at a glance and a lost row by name. */
const replyLines = 120
const lastLine = `line ${String(replyLines).padStart(3, '0')} of the transcript`
const reply = Array.from({ length: replyLines }, (_, index) => `line ${String(index + 1).padStart(3, '0')} of the transcript`).join('\n')

/** One tmux server of this test's own: a socket name under the run's scratch directory, so no other server is touched. */
interface Multiplexer {
  readonly socket: string
}

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/**
 * The shell the pane runs: the pty's modes before the TUI, the TUI itself in the foreground (a background job would get
 * `/dev/null` for stdin), the same modes after it quit, then a line to wait on. The trailing `read` blocks without a
 * timer and keeps the pane — the screen the TUI gave back — alive until the test is done reading it.
 *
 * With `pidFile`, the TUI runs behind one more `/bin/sh -c` that writes its own `$$` there and `exec`s the CLI, so the
 * file names the `notre` process itself and a signal sent to it is not stopped by a wrapper shell.
 */
const paneScript = (options: {
  readonly home: string
  readonly project: string
  readonly scripted: string
  readonly before: string
  readonly after: string
  readonly pidFile?: string
}) => {
  const environment = [
    `HOME=${quote(options.home)}`,
    `NOTRECODE_HOME=${quote(options.home)}`,
    `NOTRECODE_SCRIPTED_MODEL=${quote(options.scripted)}`,
    `PATH=${quote(process.env['PATH'] ?? '/usr/bin:/bin')}`,
    'TERM=xterm-256color',
    // The pane's text is the evidence; colours would only be escape sequences around it.
    'NO_COLOR=1',
  ].join(' ')
  // `echo $$ > "$0"; shift; exec "$@"`: the file names the process that ends up running `notre`, not a wrapper's pid.
  const tui =
    options.pidFile === undefined
      ? `${quote(process.execPath)} ${quote(cli)} tui --color none`
      : `/bin/sh -c ${quote('echo $$ > "$0"; shift; exec "$@"')} ${quote(options.pidFile)} x ${quote(process.execPath)} ${quote(cli)} tui --color none`
  return [
    `stty -a > ${quote(options.before)}`,
    `${environment} ${tui}`,
    `stty -a > ${quote(options.after)}`,
    `stty size >> ${quote(options.after)}`,
    `printf 'notre tui exited\\n'`,
    `read line`,
  ].join('\n')
}

/** One tmux client command against this test's own server, with what tmux said when it failed. */
const tmuxClient = (mux: Multiplexer, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make('tmux', ['-S', mux.socket, '-f', '/dev/null', ...args], {
        // `-f /dev/null`: the person's `~/.tmux.conf` (mouse, prefixes, sizes) never reaches this server.
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    const [stdout, stderr, exited] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
      { concurrency: 'unbounded' },
    )

    return { stdout, stderr, exited: Number(exited) }
  })

/** The same, for a command that must succeed: its stdout, or a defect naming the command and tmux's own words. */
const tmux = (mux: Multiplexer, args: ReadonlyArray<string>, what: string) =>
  Effect.gen(function* () {
    const result = yield* tmuxClient(mux, args)
    if (result.exited !== 0) return yield* Effect.die(new Error(`${what}: tmux ${args.join(' ')} exited ${result.exited}: ${result.stderr.trim()}`))

    return result.stdout
  })

/** What tmux's own format table says about a pane: the alternate screen, the cursor, the size, the mouse request. */
const shown = (mux: Multiplexer, session: string, format: string) =>
  tmux(mux, ['display-message', '-p', '-t', session, format], `display-message ${format}`).pipe(Effect.map(text => text.trim()))

/** The pane as it is drawn now, without escape sequences: the frame, as text. */
const paneText = (mux: Multiplexer, session: string) => tmux(mux, ['capture-pane', '-p', '-t', session], `capture-pane ${session}`)

/** Keys as a person presses them (`Enter`, `Escape`, `C-q`), or literal bytes of the same length a terminal sends. */
const send = (mux: Multiplexer, session: string, keys: string, options?: { readonly literal?: boolean }) =>
  tmux(mux, ['send-keys', '-t', session, ...(options?.literal === true ? ['-l'] : []), keys], `send-keys ${JSON.stringify(keys)}`)

/**
 * An SGR mouse report as a terminal sends it while the application asks for mouse reporting (`?1000h ?1006h`, what
 * `Paint.enter` writes): the button, the 1-based cell, and `M` for a press or a wheel notch, `m` for the release. 64 and
 * 65 are the wheel, 0 the left button. tmux forwards these to the pane once `mouse` is on, and `send-keys -l` writes the
 * same bytes into the pane's input, which is what a wheel is from the application's side.
 */
const mouseReport = (button: number, column: number, row: number, final: 'M' | 'm' = 'M'): string => `\u001b[<${button};${column};${row}${final}`

/** Waits for text the pane draws; a signal from the frame, never a sleep. */
const drawn = (mux: Multiplexer, session: string, needle: string, what: string, timeout: Duration.Input = '120 seconds') =>
  eventually(
    paneText(mux, session).pipe(Effect.map(text => (text.includes(needle) ? text : undefined))),
    `${what}: the pane never drew ${JSON.stringify(needle)}`,
    timeout,
  )

/** The same, for text that has to be gone again: what a closed overlay leaves behind. */
const cleared = (mux: Multiplexer, session: string, needle: string, what: string, timeout: Duration.Input = '60 seconds') =>
  eventually(
    paneText(mux, session).pipe(Effect.map(text => (text.includes(needle) ? undefined : text))),
    `${what}: the pane still drew ${JSON.stringify(needle)}`,
    timeout,
  )

/** The first frame: the alternate screen is on (a signal, not a timer) and the empty sidebar of a fresh home is drawn. */
const booted = (mux: Multiplexer, session: string, what: string) =>
  Effect.gen(function* () {
    yield* eventually(
      shown(mux, session, '#{alternate_on}').pipe(Effect.map(value => (value === '1' ? value : undefined))),
      `${what}: notre tui never entered the alternate screen`,
      '120 seconds',
    )
    return yield* drawn(mux, session, 'threads 0', `${what}: the sidebar of a fresh home`)
  })

/** The `line NNN` number of the first transcript row in view: what the wheel and the keyboard move. */
const topRow = (text: string) => {
  const match = /line (\d{3}) of the transcript/u.exec(text)
  return match === null ? undefined : Number(match[1])
}

/** Evidence next to the feature (golden rule 9), only with `NOTRECODE_SCREENSHOTS=1`. */
const record = (options: { readonly name: string; readonly note: string; readonly text: string }) =>
  Effect.gen(function* () {
    if (!recording) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${options.name}.txt`), `${options.note}\n\n${options.text.trimEnd()}\n`)
  })

/**
 * What the terminal must be after Ctrl+Q: the alternate screen back, the cursor visible, and — the part no escape
 * sequence can fake — the pty in the modes the pane's shell had before the TUI took it. `stty -a` is read from both
 * files and typed text is echoed into the pane, so the flags and the behaviour are both checked.
 */
const restored = (options: {
  readonly mux: Multiplexer
  readonly session: string
  readonly what: string
  readonly before: string
  readonly after: string
  readonly columns: number
  readonly rows: number
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const flags = (text: string) => new Set(text.split(/\s+/u))
    const before = flags(yield* fs.readFileString(options.before))
    const after = yield* fs.readFileString(options.after)
    for (const flag of ['echo', 'icanon', 'isig']) {
      assert.isTrue(before.has(flag), `${options.what}: the pane's shell did not have ${flag} on before notre tui started`)
      assert.isTrue(flags(after).has(flag), `${options.what}: ${flag} is still off after notre tui quit, so raw mode was left behind`)
    }
    for (const flag of ['-echo', '-icanon'])
      assert.isFalse(flags(after).has(flag), `${options.what}: ${flag} was left on after notre tui quit, so raw mode was left behind`)
    // The pty the TUI drew into was the multiplexer's own cell grid, not 80x24 scaled into it.
    assert.strictEqual(after.trimEnd().split('\n').at(-1)?.trim(), `${options.rows} ${options.columns}`, `${options.what}: the pty did not keep its size`)
    assert.strictEqual(yield* shown(options.mux, options.session, '#{alternate_on}'), '0', `${options.what}: the alternate screen was still on after quit`)
    assert.strictEqual(yield* shown(options.mux, options.session, '#{cursor_flag}'), '1', `${options.what}: the cursor was still hidden after quit`)
    // Behaviour, not only flags: with echo back, a typed line shows up in the pane before the shell reads it.
    yield* send(options.mux, options.session, 'echo is back', { literal: true })
    return yield* drawn(options.mux, options.session, 'echo is back', `${options.what}: typing after quit was not echoed`)
  })

/** One scratch installation: the home the TUI boots on, the project it runs in, and where `stty -a` lands. */
const installation = (root: string, name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(root, name)
    const home = path.join(directory, 'home')
    const project = path.join(directory, 'project')
    const modes = path.join(directory, 'modes')
    for (const created of [home, project, modes]) yield* fs.makeDirectory(created, { recursive: true })
    // `notre tui` in the default `auto` mode starts this home's shared server, which outlives the pane by its idle window
    // and then writes into the home: stop it before the temporary root is removed, so nothing writes there afterwards.
    // Each test calls this before `server`, so the stop runs after `kill-server` ended the pane: a TUI still running
    // would start the shared server again.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const stop = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [cli, 'server', 'stop', '--now', '--yes'], {
            env: { HOME: home, NOTRECODE_HOME: home },
            extendEnv: true,
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
          }),
        )
        yield* stop.exitCode
      }).pipe(Effect.scoped, Effect.ignore),
    )
    const scripted = path.join(directory, 'scripted.json')
    yield* fs.writeFileString(scripted, JSON.stringify([{ text: [reply] }]))

    return {
      home,
      project,
      scripted,
      before: path.join(modes, 'before.txt'),
      after: path.join(modes, 'after.txt'),
      pid: path.join(modes, 'pid'),
    }
  })

/**
 * The server this test owns, released by killing it — by socket name, so no other server on the box is ever touched.
 * A pane ends itself once its `read` returns; this release is the path a failing assertion takes instead.
 */
const server = (mux: Multiplexer) =>
  Effect.acquireRelease(tmux(mux, ['start-server'], 'start-server'), () => tmuxClient(mux, ['kill-server']).pipe(Effect.ignore))

/**
 * One signal to one pid this test wrote itself (`apps/cli/test/repl-exit-pty.system.test.ts` does the same): never a
 * pattern, so no other `notre` on the box is touched. `-TERM` is what a person's `kill` sends and what `runMain` turns
 * into the interrupt that runs the display's finalizer.
 */
const killPid = (signal: string, pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(ChildProcess.make('kill', [signal, `${pid}`], { stdin: 'ignore' }))
    yield* child.exitCode
  }).pipe(Effect.ignore)

describe('notretui in tmux', () => {
  it.live(
    '80x24: Esc closes the keys overlay, the wheel scrolls the transcript back nine rows, a click focuses the sidebar, and Ctrl+Q gives the terminal back',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tmux-' }))
        const mux: Multiplexer = { socket: path.join(root, 'mux') }
        const tui = yield* installation(root, 'narrow')
        yield* server(mux)
        yield* tmux(mux, ['new-session', '-d', '-s', 'tui', '-x', '80', '-y', '24', '-c', tui.project, '/bin/sh', '-c', paneScript(tui)], 'new-session 80x24')
        // A person's tmux has mouse on; the TUI's own request (`#{mouse_any_flag}`) is what makes the wheel reach it.
        yield* tmux(mux, ['set-option', '-g', 'mouse', 'on'], 'set-option mouse')

        const first = yield* booted(mux, 'tui', 'the 80x24 pane')
        assert.strictEqual(yield* shown(mux, 'tui', '#{window_width}x#{window_height}'), '80x24', 'tmux did not give the pane 80x24 columns')
        assert.strictEqual(yield* shown(mux, 'tui', '#{mouse_any_flag}'), '1', 'the TUI never asked the multiplexer for mouse reports')
        yield* record({ name: 'tmux-80x24-boot', note: '$ notre tui, in tmux at 80x24, on a fresh home (first frame)', text: first })

        // Esc closes an overlay: `?` opens the keys of what has focus, Esc gives the frame back.
        yield* send(mux, 'tui', '?', { literal: true })
        const help = yield* drawn(mux, 'tui', 'keys · composer', 'the keys overlay from composer focus')
        yield* record({ name: 'tmux-80x24-help', note: '$ notre tui, tmux 80x24, `?` with the composer focused', text: help })
        yield* send(mux, 'tui', 'Escape')
        yield* cleared(mux, 'tui', 'keys · composer', 'the keys overlay after Esc')
        yield* drawn(mux, 'tui', 'threads 0', 'the frame after Esc closed the overlay')

        yield* send(mux, 'tui', 'alpha beta gamma', { literal: true })
        yield* drawn(mux, 'tui', 'alpha beta gamma', 'the original draft')
        yield* send(mux, 'tui', '\u001b[1;3D\u001b[1;6Dword ', { literal: true })
        const edited = yield* drawn(mux, 'tui', 'alpha word gamma', 'the draft edited by word jump and word selection')
        const rows = edited.split('\n')
        const y = rows.findIndex(row => row.includes('alpha word gamma'))
        const x = (rows[y] ?? '').indexOf('alpha word gamma')
        yield* send(mux, 'tui', mouseReport(0, x + 7, y + 1) + mouseReport(32, x + 12, y + 1) + mouseReport(0, x + 12, y + 1, 'm'), { literal: true })
        yield* send(mux, 'tui', 'mouse ', { literal: true })
        const selected = yield* drawn(mux, 'tui', 'alpha mouse gamma', 'the draft edited by a mouse drag')
        yield* record({
          name: 'tmux-80x24-draft-selection',
          note: '$ notre tui, tmux 80x24, replaced a word first by keyboard and then by mouse drag',
          text: selected,
        })

        // One turn: the scripted reply is 120 numbered rows, so the transcript is taller than the pane and scrolls.
        yield* send(mux, 'tui', 'C-a')
        yield* send(mux, 'tui', 'hello from tmux', { literal: true })
        yield* drawn(mux, 'tui', '● idle', 'the ready connection before submitting the draft')
        yield* send(mux, 'tui', 'Enter')
        const answered = yield* drawn(mux, 'tui', lastLine, 'the scripted reply')
        const beforeWheel = topRow(answered)
        assert.isDefined(beforeWheel, `the transcript drew no numbered row: ${answered.slice(-600)}`)

        // Three wheel notches up, three rows each (a wheel moves the transcript view by three rows): nine rows back.
        for (let notch = 0; notch < 3; notch++) yield* send(mux, 'tui', mouseReport(64, 60, 12), { literal: true })
        const scrolled = yield* eventually(
          paneText(mux, 'tui').pipe(Effect.map(text => (topRow(text) === (beforeWheel ?? 0) - 9 ? text : undefined))),
          `the wheel never moved the transcript back nine rows from line ${String(beforeWheel)}`,
          '60 seconds',
        )
        yield* record({ name: 'tmux-80x24-scrolled', note: '$ notre tui, tmux 80x24, three wheel notches up over the transcript', text: scrolled })

        // A click focuses the panel it lands in: the thread row in the sidebar, which `?` then names.
        yield* send(mux, 'tui', mouseReport(0, 4, 3), { literal: true })
        yield* send(mux, 'tui', mouseReport(0, 4, 3, 'm'), { literal: true })
        yield* send(mux, 'tui', '?', { literal: true })
        const sidebar = yield* drawn(mux, 'tui', 'keys · sidebar', 'the keys overlay from the sidebar the click focused')
        assert.strictEqual(yield* shown(mux, 'tui', '#{cursor_flag}'), '0', 'the sidebar draws no caret, so the frame hid the cursor')
        yield* record({ name: 'tmux-80x24-sidebar', note: '$ notre tui, tmux 80x24, a click on the sidebar thread row, then `?`', text: sidebar })
        yield* send(mux, 'tui', 'Escape')
        yield* cleared(mux, 'tui', 'keys · sidebar', 'the keys overlay after Esc')

        // Ctrl+Q: the shell gets the screen, the cursor and the modes back before the process ends.
        yield* send(mux, 'tui', 'C-q')
        yield* drawn(mux, 'tui', 'notre tui exited', 'the shell after Ctrl+Q')
        const back = yield* restored({ mux, session: 'tui', what: 'the 80x24 pane', before: tui.before, after: tui.after, columns: 80, rows: 24 })
        yield* record({ name: 'tmux-80x24-restored', note: '$ notre tui, tmux 80x24, after Ctrl+Q: the shell, with typed text echoed again', text: back })

        // The shell's `read` returns and the pane ends itself: the server exits with its last session.
        yield* send(mux, 'tui', 'Enter')
        yield* eventually(
          tmuxClient(mux, ['has-session', '-t', 'tui']).pipe(Effect.map(result => (result.exited === 0 ? undefined : true))),
          'the pane did not end after its shell read the typed line',
          '60 seconds',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // Two boots of the runtime behind the panes, one scripted turn, and tmux's own start: 4 s on an idle machine.
    180_000,
  )

  it.live(
    '200x50: eleven screens return to the composer and the shell gets the full cell grid back',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tmux-wide-' }))
        const mux: Multiplexer = { socket: path.join(root, 'mux') }
        const tui = yield* installation(root, 'wide')
        // Team needs federation. Keep the optional screens on this pane's scratch installation only.
        const enabled = ['ai-accounts', 'budgets', 'federation', 'team', 'portals', 'tracing']
        const builtin = Object.fromEntries(enabled.map(id => [id, { enabled: true }]))
        yield* fs.writeFileString(path.join(tui.home, 'config.json'), JSON.stringify({ plugins: { builtin } }))
        yield* server(mux)
        yield* tmux(mux, ['new-session', '-d', '-s', 'tui', '-x', '200', '-y', '50', '-c', tui.project, '/bin/sh', '-c', paneScript(tui)], 'new-session 200x50')
        yield* tmux(mux, ['set-option', '-g', 'mouse', 'on'], 'set-option mouse')

        const wide = yield* booted(mux, 'tui', 'the 200x50 pane')
        assert.strictEqual(yield* shown(mux, 'tui', '#{window_width}x#{window_height}'), '200x50', 'tmux did not give the pane 200x50 cells')
        const lines = wide.replace(/\n$/u, '').split('\n')
        assert.lengthOf(lines, 50, 'the frame did not fill 50 rows of the 200x50 pane')
        assert.strictEqual(Math.max(...lines.map(line => line.length)), 200, 'the frame did not fill 200 columns of the 200x50 pane')
        yield* record({ name: 'tmux-200x50-boot', note: '$ notre tui, in tmux at 200x50 (first frame)', text: wide })

        // Portals needs a selected thread. The turn can also leave a checkpoint, usage and traces.
        yield* drawn(mux, 'tui', '● idle', 'the wide pane is connected')
        yield* send(mux, 'tui', 'open the screen tour', { literal: true })
        yield* send(mux, 'tui', 'Enter')
        yield* drawn(mux, 'tui', lastLine, 'the wide pane has a thread')
        const screens = [
          ['Checkpoints', /· seq \d+|nothing yet/u],
          ['Workspaces', /\[s\] Status|nothing yet/u],
          ['Processes', /\[s\] Start|nothing yet/u],
          ['Usage', /Usage · by |nothing yet/u],
          ['Budgets', /nothing yet/u],
          ['Plugins', /\[i\] Info/u],
          ['Accounts', /Accounts · (?:enabled|disabled)|nothing yet/u],
          ['Team', /No team yet/u],
          ['Portals', /nothing yet/u],
          ['Traces', /\[s\] Spans|nothing yet/u],
          ['Decisions', /No decision yet|\[⏎\] Details/u],
        ] as const
        for (const [title, content] of screens) {
          const slash = `/${title.toLowerCase()}`
          const heading = `${title} · `
          yield* send(mux, 'tui', slash, { literal: true })
          yield* drawn(mux, 'tui', slash, `the composer offers ${slash}`)
          yield* send(mux, 'tui', 'Enter')
          const frame = yield* eventually(
            paneText(mux, 'tui').pipe(Effect.map(text => (text.includes(heading) && !text.includes('loading…') && content.test(text) ? text : undefined))),
            `${slash} never drew its rows or empty state`,
            '60 seconds',
          )
          // A failed read also draws "nothing yet", with a recovery message above the footer.
          assert.notInclude(frame, ' ! ', `${slash} reported an error`)
          yield* send(mux, 'tui', 'Escape')
          yield* cleared(mux, 'tui', heading, `Escape closes ${title}`)
          yield* send(mux, 'tui', '?', { literal: true })
          yield* drawn(mux, 'tui', 'keys · composer', `composer focus after ${slash}`)
          yield* send(mux, 'tui', 'Escape')
          yield* cleared(mux, 'tui', 'keys · composer', `close help after ${slash}`)
        }

        yield* send(mux, 'tui', 'C-q')
        yield* drawn(mux, 'tui', 'notre tui exited', 'the shell after Ctrl+Q at 200x50')
        yield* restored({ mux, session: 'tui', what: 'the 200x50 pane', before: tui.before, after: tui.after, columns: 200, rows: 50 })

        yield* send(mux, 'tui', 'Enter')
        yield* eventually(
          tmuxClient(mux, ['has-session', '-t', 'tui']).pipe(Effect.map(result => (result.exited === 0 ? undefined : true))),
          'the wide pane did not end after its shell read the typed line',
          '60 seconds',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // One boot, a scripted turn and eleven screen reads through the terminal.
    120_000,
  )

  it.live(
    'kill -TERM restores the pane: alternate screen, cursor, mouse reporting and the pty modes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tmux-term-' }))
        const mux: Multiplexer = { socket: path.join(root, 'mux') }
        const tui = yield* installation(root, 'term')
        yield* server(mux)
        // The pane writes the `notre` pid before it starts, so the signal reaches the TUI itself and nothing else.
        yield* tmux(
          mux,
          ['new-session', '-d', '-s', 'term', '-x', '80', '-y', '24', '-c', tui.project, '/bin/sh', '-c', paneScript({ ...tui, pidFile: tui.pid })],
          'new-session 80x24 for kill -TERM',
        )
        yield* tmux(mux, ['set-option', '-g', 'mouse', 'on'], 'set-option mouse')

        yield* booted(mux, 'term', 'the 80x24 pane before kill -TERM')
        // The sidebar is drawn while the TUI still connects. A signal in that moment leaves a shared server that is only
        // starting, which the stop in `installation` cannot find yet, and it then outlives the test.
        yield* drawn(mux, 'term', '● idle', 'the 80x24 pane is connected before kill -TERM')
        assert.strictEqual(
          yield* shown(mux, 'term', '#{mouse_any_flag}'),
          '1',
          'the TUI never asked the multiplexer for mouse reports, so there is nothing for kill -TERM to turn off',
        )

        const written = (yield* fs.readFileString(tui.pid)).trim()
        const pid = Number(written)
        assert.isTrue(Number.isInteger(pid) && pid > 0, `the pane wrote no pid for notre tui: ${JSON.stringify(written)}`)
        yield* killPid('-TERM', pid)
        yield* drawn(mux, 'term', 'notre tui exited', 'the shell after kill -TERM', '30 seconds')
        const back = yield* restored({ mux, session: 'term', what: 'after kill -TERM', before: tui.before, after: tui.after, columns: 80, rows: 24 })
        assert.strictEqual(
          yield* shown(mux, 'term', '#{mouse_any_flag}'),
          '0',
          'after kill -TERM: mouse reporting was still on, so a click prints [<0;…M in the shell',
        )
        yield* record({
          name: 'tmux-80x24-sigterm-restored',
          note: 'notre tui after kill -TERM: the shell prompt, echo back, mouse reporting off',
          text: back,
        })

        yield* send(mux, 'term', 'Enter')
        yield* eventually(
          tmuxClient(mux, ['has-session', '-t', 'term']).pipe(Effect.map(result => (result.exited === 0 ? undefined : true))),
          'the pane did not end after its shell read the typed line',
          '60 seconds',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // One boot of the runtime, one tmux start and one signal: kill -TERM is handled on the same path as Ctrl+Q.
    120_000,
  )
})
