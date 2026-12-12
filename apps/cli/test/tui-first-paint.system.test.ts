import { assert, describe, it } from '@effect/vitest'
import { Thread } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { spawnPty } from './pty.ts'
import { platform } from './shared-server.ts'

/**
 * `mao tui` used to show a person nothing until it had picked a runtime: the thin client attaches to a shared server, the
 * in-process one boots a kernel, and either way the first byte on screen was the loop's empty `○ connecting` frame. The
 * frame a previous session left is one file read (`app/first-frame.ts`), so the command paints it before that decision
 * and the boot a plugin can hold never hides it.
 */

/** The row only the cache can put on screen: this home's kernel has never heard of it. */
const cached: Thread = {
  id: 'thread-from-the-last-session',
  title: 'cached-q38-title',
  project: null,
  createdBy: { id: 'me', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
}

/** What a session writes to `<home>/tui/first-frame.json` (`FirstFrame.remember`, through the same document). */
const CachedFrame = Schema.Struct({
  version: Schema.Literal(1),
  at: Schema.Number,
  threads: Schema.Array(Thread),
})
const encodeCachedFrame = Schema.encodeSync(Schema.fromJsonString(CachedFrame))

/** A plugin whose setup never finishes, so the boot this command would wait for never answers. */
const hold = `import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'

export default definePlugin({ id: 'hold', version: '1.0.0', setup: Effect.never })
`

describe('mao tui paints the cached first frame', () => {
  it.live(
    'the threads the last session left are on screen while the boot is still held by a plugin',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const home = path.join(import.meta.dirname, '..', '.runtime', `first-paint-${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.makeDirectory(path.join(home, 'tui'), { recursive: true })
        yield* fs.writeFileString(path.join(home, 'tui', 'first-frame.json'), encodeCachedFrame({ version: 1, at: 0, threads: [cached] }))
        yield* fs.writeFileString(path.join(home, 'plugins', 'hold.plugin.ts'), hold)

        const terminal = yield* Effect.acquireRelease(
          spawnPty({
            args: ['tui', '--color', 'none'],
            cwd: home,
            env: {
              HOME: home,
              NOTRECODE_HOME: home,
              NOTRECODE_PROJECT: home,
              // No shared server: the command takes its in-process path, whose boot the plugin holds.
              NOTRECODE_SHARED_SERVER: 'off',
              TERM: 'xterm-256color',
              PATH: globalThis.process?.env?.PATH ?? '/usr/bin:/bin',
            },
            pidFile: path.join(home, 'first-paint.pid'),
          }),
          session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
        )
        const frame = yield* terminal.waitFor(
          cached.title,
          '`mao tui` drew nothing while its boot was still running: the cached frame must not wait for a runtime',
          '20 seconds',
        )
        // The alternate screen: a frame, not a line of output, painted before the command picked anything.
        assert.include(frame, '\u001b[?1049h')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // One PTY `mao tui` whose boot is held open, and the 20 s window the first frame has to appear in.
    120_000,
  )
})
