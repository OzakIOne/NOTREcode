import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runCommand } from '../src/app/commands.ts'
import type { Msg } from '../src/app/model.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { scratchHome } from './harness.ts'
import { journalPlugin, journalTool } from './fixtures/journal-formatter.ts'

await loadedBoot()

/**
 * A Formatter render spec in the TUI (`plans/17-verification-debt.md` EX1). The CLI half is proven
 * (`apps/cli/test/generated.test.ts`): `notre journal show e1` prints the lines `journal.render` answered. The terminal's
 * palette rows and slash commands run through `Invoke`, which carries the exposure's render spec; this proves that the
 * `Invoked` message a person reads holds the formatter's lines, not the entry's JSON. The trap is that a swallowed
 * formatter failure prints the encoded output and looks like a working action, so the assertion is the exact text.
 */

describe('a Formatter render spec in the TUI', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the Invoke answer is the formatter lines, the status line included, never the entry JSON',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = yield* bootedConnection({
            home,
            project: null,
            pluginLoad: 'off',
            capabilities: [],
            plugins: [journalPlugin()],
          })
          yield* Effect.addFinalizer(() => connection.close)

          const tool = journalTool()
          const messages: Array<Msg> = []
          yield* runCommand(connection, { _tag: 'Invoke', operation: tool.operation, input: JSON.stringify({ id: 'e1' }), render: tool.render }, msg =>
            Effect.sync(() => void messages.push(msg)),
          )
          assert.strictEqual(messages.length, 1, 'one answer: the action does not retry')
          const answer = messages[0]
          assert.strictEqual(answer?._tag, 'Invoked')
          const invoked = answer?._tag === 'Invoked' ? answer : undefined
          // The formatter answers a text line and a status line: the terminal prints both, joined by a newline, exactly.
          assert.strictEqual(invoked?.text, 'e1: a first entry\n3 words in journal.show')
          assert.isFalse(invoked?.isError, 'the formatter ran, so nothing failed')
          assert.notInclude(invoked?.text ?? '', '"words"', 'the rendered lines replaced the entry JSON')
        }).pipe(Effect.scoped),
      // Boots a local runtime with SQLite: ~1.5 s here, more on a loaded worker.
      20_000,
    )
  })
})
