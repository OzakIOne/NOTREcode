import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { scratch } from './harness.ts'
import { spawnPty, type PtySession } from './pty.ts'
import { daemonKnobs, dial, eventually, platform, readServer, spawnDaemon, ws } from './shared-server.ts'

const source = new URL('../src/', import.meta.url)

/** The relative specifiers a file imports or re-exports statically; a dynamic `import()` is not one of them. */
const staticImports = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(/(?:^|\n)\s*(?:import|export)[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/gu)].flatMap(match =>
    [match[1] ?? match[2]].flatMap(specifier => (specifier === undefined || !specifier.startsWith('.') ? [] : [specifier])),
  )

/**
 * The REPL's `--resume` picker (`thread-picker.ts`) is a screen, not part of a plain boot: importing it statically put
 * its module in every `mao` REPL start, for a picker only `-r` with no id opens. The graph below is the static imports of
 * `repl-loop.ts`, walked to the leaves, so a module that reaches the picker statically — however deep — is caught.
 */
describe('the REPL’s module graph', () => {
  it.effect('a plain REPL boot reaches the resume picker only through a dynamic import', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* path.fromFileUrl(source)
      const read = (file: string) => fs.readFileString(path.join(directory, file))

      const reached = new Set<string>()
      const pending = ['repl-loop.ts']
      while (pending.length > 0) {
        const file = pending.pop()
        if (file === undefined || reached.has(file)) continue
        reached.add(file)
        for (const specifier of staticImports(yield* read(file))) pending.push(path.normalize(path.join(path.dirname(file), specifier)))
      }

      assert.isAbove(reached.size, 10, 'the walk reaches the loop’s imports, so an empty graph is not a pass')
      assert.notInclude([...reached], 'thread-picker.ts', 'a static edge would load the picker on every REPL boot')
      const loop = yield* read('repl-loop.ts')
      assert.notMatch(loop, /from\s*'\.\/thread-picker\.ts'/u, 'no static import names the picker')
      assert.include(loop, "import('./thread-picker.ts')", 'the picker is imported where the picker opens')
      assert.isTrue(yield* fs.exists(path.join(directory, 'thread-picker.ts')), 'the module the dynamic import names exists')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

/** How often a needle appears in what the terminal printed: a line the REPL ran twice printed its output twice. */
const occurrences = (text: string, needle: string) => text.split(needle).length - 1

/** Waits until the terminal printed `needle` at least `count` times, then fails the test naming what it printed. */
const waitForCount = (session: PtySession, needle: string, count: number, what: string) =>
  Effect.gen(function* () {
    const seen = yield* session
      .text()
      .pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: text => occurrences(text, needle) >= count }), Effect.timeoutOption('30 seconds'))
    if (Option.isNone(seen)) {
      const text = yield* session.text()
      return yield* Effect.fail(new Error(`${what}: expected ${count} × ${JSON.stringify(needle)}; saw: ${text.slice(-2000)}`))
    }
    return seen.value
  })

/**
 * The REPL's line editing in a real terminal (T4): Tab completes the `/` command under the cursor, Up recalls the line
 * just run, and Tab completes an `@` mention to the token a composer inserts — the same tokens the web and TUI post.
 * Nothing here runs a turn: no model, no tokens.
 */
describe('line editing in a terminal', () => {
  it.live(
    'tab completes /he to /help, Up recalls the line just run, and tab completes @wor to the thread’s token',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = yield* fs.realPath(dirs.project)
        const daemon = yield* spawnDaemon({ home: dirs.home, env: daemonKnobs, stdin: 'ignore' })
        yield* Effect.addFinalizer(() => daemon.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')))
        const slot = yield* eventually(readServer(dirs.home), 'the shared server wrote no server.json', '60 seconds')
        const token = (yield* fs.readFileString(path.join(slot.directory, 'token'))).trim()
        const audit = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* dial(ws(slot.file, project), token)
            const thread = yield* client.invoke(threadsCreate, { title: 'workspace audit', project })
            yield* client.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'audit the workspace' }] })
            return thread
          }),
        )

        const session = yield* Effect.acquireRelease(
          spawnPty({
            args: ['-r', audit.id],
            cwd: project,
            env: { HOME: dirs.home, NOTRECODE_HOME: dirs.home, PATH: globalThis.process?.env?.PATH ?? '/usr/bin:/bin' },
            pidFile: path.join(dirs.root, 'complete.pid'),
          }),
          typed => typed.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
        )
        yield* session.waitFor('Ctrl-D to leave', 'the REPL printed its banner')
        // This line is the help screen's own `!<command>` row: every run of /help prints it once.
        const shellHelp = 'Run a shell command in the project'

        // Tab: `/he` becomes `/help `, a unique command with the space that ends it.
        yield* session.type('/he\t')
        yield* session.waitFor('› /help ', 'tab completed /he to /help')
        yield* session.type('\r')
        yield* waitForCount(session, shellHelp, 1, 'Enter ran the completed /help')

        // Up recalls the line just run; Enter runs it again.
        yield* session.type('\u001b[A')
        yield* waitForCount(session, '› /help', 2, 'Up recalled /help on the edited line')
        yield* session.type('\r')
        yield* waitForCount(session, shellHelp, 2, 'Enter ran the recalled /help a second time')

        // Tab after `@`: the thread titled `workspace audit` completes to the token a composer inserts.
        yield* session.type('look at @wor\t')
        yield* session.waitFor(`look at @thread:${audit.id} `, 'tab completed the mention to the thread token')

        yield* session.type('\u0015')
        yield* session.type('/exit\n')
        const exit = yield* session.exitWithin('10 seconds')
        assert.isTrue(Option.isSome(exit), `the REPL left on /exit; saw: ${(yield* session.text()).slice(-800)}`)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    180_000,
  )
})
