import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { connect, connectLocal } from '@maocode/sdk'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal } from './harness.ts'

const token = 'tui-bob-token-7c21'

/** The TUI's needs beyond `@default` (agent turns, pickers, palette, search), as apps/tui/README.md documents. */
const tuiExposure = ['@default', 'agent.run', 'agent.steer', 'agent.interrupt', 'agent.events', 'agents.list', 'models.list', 'tools.list', 'threads.search']

describe('remote', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the same TUI drives a server over a token: thread list, a turn, the palette',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-tui-remote-' })
          const home = path.join(root, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            JSON.stringify({ server: { port: 0, tokens: [{ token: 'secret:BOB', participant: { id: 'bob', kind: 'human' } }], expose: tuiExposure } }),
          )
          const host = yield* Effect.acquireRelease(
            Effect.sync(() =>
              connectLocal({
                home,
                project: null,
                profile: 'server',
                env: { NOTRECODE_SECRET_BOB: token },
                capabilities: ['models', 'agent-loop'],
                scripted: [{ text: ['Hello over the wire.'] }],
              }),
            ),
            client => Effect.promise(() => client.close()),
          )
          const info = yield* Effect.promise(() => host.call('runtime.info', {}))
          const address = info.server
          if (address === null) return assert.fail('the server profile binds the transport')
          const remote = yield* Effect.acquireRelease(
            Effect.promise(() => connect(address.url, { token })),
            client => Effect.promise(() => client.close()),
          )

          const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
          const frames = yield* makeFrames
          const tui = yield* runTui({ connection: remote.effect, color: 'none', onFrame: frames.onFrame }).pipe(
            Effect.provideService(Terminal.Terminal, term.terminal),
            Effect.forkScoped,
          )
          const connected = yield* frames.until(seen => seen.model.connection === 'ready')
          assert.strictEqual(connected.model.me, 'bob', 'calls run as the token participant')
          assert.include(connected.text, ' remote ')

          yield* term.type('Hi from the TUI')
          yield* term.press('return')
          const replied = yield* frames.until(seen => seen.text.includes('Hello over the wire.') && seen.model.run === null && seen.text.includes('✓ done'))
          assert.include(replied.text, '● Hi from the TUI')

          yield* term.press('ctrl+p')
          yield* term.type('threads.list')
          yield* frames.until(seen => seen.model.overlay._tag === 'Palette' && seen.model.tools !== null && seen.text.includes('› threads.list    '))
          yield* term.press('return', 'return')
          const result = yield* frames.until(seen => seen.model.overlay._tag === 'OpResult')
          // threads.list has a render spec: the result is its rendered row (id, time, title), not pretty JSON.
          assert.match(result.text, /[0-9a-f-]{36}\s+\S+Z\s+Hi from/u, 'the palette ran the exposed operation over the socket')

          yield* term.press('escape', 'ctrl+q')
          yield* Fiber.join(tui)
        }).pipe(Effect.scoped),
      // A server runtime, a socket and a scripted turn: about a second here.
      20_000,
    )
  })
})
