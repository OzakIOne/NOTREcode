import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

/** A plugin file as a person drops one into the installation's plugin directory: the public API, nothing else. */
const droppedPlugin = `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp'
import { Effect, Schema } from 'effect'

const ping = defineOperation({ id: 'demo.ping', kind: 'query', description: 'Pings the dropped plugin.', input: Schema.Struct({}), output: Schema.String })

export default definePlugin({
  id: 'demo-dropped',
  version: '1.0.0',
  operations: [ping],
  setup: Effect.succeed([
    contribute(ping).impl({ name: 'pong', run: () => Effect.succeed('pong') }),
    exposeTools({ name: 'demo-dropped', entries: [{ _tag: 'Tool', operation: 'demo.ping' }] }),
  ]),
})
`

/** Whether the palette, filtered to `demo`, draws a row for `demo.ping`. */
const listsDemoPing = (seen: { readonly text: string; readonly model: { readonly overlay: { readonly _tag: string } } }) =>
  seen.model.overlay._tag === 'Palette' && seen.text.includes('demo.ping')

/**
 * A TUI follows the kernel's generations: a plugin installed or removed under a running TUI reaches the palette on the
 * next frame, while the TUI keeps the state it owns (the composer draft, the timeline's scroll, the open palette).
 */
describe('generations', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'a dropped plugin appears in the palette without a restart, its removal leaves, and the draft stays typed',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* scratchHome({})
          // `$NOTRECODE_HOME/plugins` is the installation source the plugin host always watches.
          const plugins = path.join(home, 'plugins')
          yield* fs.makeDirectory(plugins, { recursive: true })
          const connection = localConnection({ home, project: null, pluginLoad: 'watch', capabilities: [] })
          yield* Effect.addFinalizer(() => connection.close)

          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: 'none', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)

          // A draft, a palette filtered to the tool that is not installed yet, and the reading position.
          yield* frames.until(seen => seen.model.connection === 'ready' && seen.model.me !== '')
          yield* term.type('half a thought')
          yield* term.press('pageup')
          yield* term.press('ctrl+p')
          yield* term.type('demo')
          const opened = yield* frames.until(seen => seen.model.overlay._tag === 'Palette' && seen.model.overlay.query.text === 'demo')
          assert.strictEqual(opened.model.composer.text, 'half a thought')
          assert.notInclude(opened.text, 'demo.ping', 'the palette lists what the kernel serves now')

          yield* fs.writeFileString(path.join(plugins, 'greet.plugin.ts'), droppedPlugin)
          const installed = yield* frames.until(listsDemoPing)
          assert.strictEqual(installed.model.composer.text, 'half a thought', 'the composer keeps its draft')
          assert.deepStrictEqual(installed.model.timeline.view, opened.model.timeline.view, 'the timeline keeps its anchor')
          assert.strictEqual(installed.model.overlay._tag, 'Palette', 'the palette stays open across the generation')

          // Closing the palette shows the draft in the composer again: the state the generation never rebuilt.
          yield* term.press('escape')
          const drafted = yield* frames.until(seen => seen.model.overlay._tag === 'None' && seen.text.includes('half a thought'))
          assert.deepStrictEqual(drafted.model.timeline.view, opened.model.timeline.view)

          yield* term.press('ctrl+p')
          yield* term.type('demo')
          // The row is listed before the removal, so its absence afterwards is the removal and not a clipped list.
          const still = yield* frames.until(listsDemoPing)
          assert.strictEqual(still.model.composer.text, 'half a thought')
          yield* fs.remove(path.join(plugins, 'greet.plugin.ts'))
          const removed = yield* frames.until(seen => seen.model.overlay._tag === 'Palette' && seen.model.tools !== null && !seen.text.includes('demo.ping'))
          assert.strictEqual(removed.model.composer.text, 'half a thought')
        }),
      // The plugin host watches a directory and loads a real module; the wait is on the generation, not on a sleep.
      30_000,
    )
  })
})
