import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { threadsFork } from '@notrecode/threads/contracts'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'

await loadedBoot()

const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (process.env['NOTRECODE_SCREENSHOTS'] !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(import.meta.dirname, '..', 'artifacts', `${name}.txt`), `${seen.text}\n`)
  })

describe('branches', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the `/tree` the threads plugin contributes shows threads.tree for the open thread, with the fork under it',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
          const connection = yield* bootedConnection({
            home,
            project: null,
            capabilities: ['models', 'agent-loop'],
            scripted: [{ text: ['Looking at the cookie path.'] }],
          })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 90, rows: 24 })
          const frames = yield* makeFrames
          const tui = yield* runTui({ connection, color: 'none', onFrame: frames.onFrame }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
            Effect.forkScoped,
          )
          yield* frames.until(seen => seen.model.connection === 'ready')

          yield* term.type('Why does login fail?')
          yield* term.press('return')
          const answered = yield* frames.until(seen => seen.text.includes('Looking at the cookie path.') && seen.model.run === null)
          const thread = answered.model.selected ?? ''
          const fork = yield* connection.invoke(threadsFork, { threadId: thread, atSeq: 1 })

          // The contributed slash commands are read when the slash list opens (the boot does not pay for the catalog), so
          // the list is opened first and the row waited for, then its own name typed.
          yield* term.type('/')
          yield* frames.until(seen => seen.model.composerCommands.some(command => command.slash === 'tree'))
          yield* term.type('tree')
          yield* term.press('return')
          const shown = yield* frames.until(seen => seen.model.overlay._tag === 'OpResult' && seen.text.includes('(fork@1)'))
          assert.include(shown.text, `└ ${fork.id.slice(0, 20)}`)
          assert.include(shown.text, 'threads.tree')
          yield* record('branches', shown)
          yield* term.press('escape', 'ctrl+q')
          yield* Fiber.join(tui)
        }).pipe(Effect.scoped),
      // A cold local runtime boot (SQLite, every built-in) and one scripted turn: measured 10.0 s on a loaded m1 (the gate's
      // own run timed out at the limit), and each frame wait in `harness.ts` already budgets 20 s, so this one outlasts them.
      30_000,
    )
  })
})
