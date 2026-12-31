import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, FileSystem, Schema } from 'effect'
import { leftoversDeclare, leftoversList } from '../src/contracts.ts'
import { leftoversPlugin } from '../src/index.ts'

/**
 * A clean-up step runs through `tools.call`, which the mcp plugin serves. This is the installation without it; the steps
 * that do run are proven next to that plugin, in `plugins/mcp/test/leftovers-cleanup-steps.test.ts`.
 */

const probeNote = defineOperation({ id: 'probe.note', kind: 'mutation', input: Schema.Struct({}), output: Schema.Int })
const probe = definePlugin({
  id: 'cleanup-probe',
  version: '1.0.0',
  operations: [probeNote],
  setup: Effect.succeed([contribute(probeNote).impl({ name: 'note', run: () => Effect.succeed(0) })]),
})

describe('clean-up steps without the mcp plugin', () => {
  it.live('a step is refused with the plugin to enable, and leaves no row', () =>
    Effect.gen(function* () {
      const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'notrecode-leftovers-step-' })
      const kernel = yield* makeKernel([leftoversPlugin({ home, kinds: ['owned'] }), probe])
      const refused = yield* kernel
        .invoke(leftoversDeclare, {
          kind: 'step',
          key: 'undo',
          title: 'undo',
          detail: 'undo what the thread set up',
          step: { operation: 'probe.note', input: {} },
        })
        .pipe(Effect.flip)
      assert.include(refused.message, 'enable the mcp plugin')
      assert.deepStrictEqual((yield* kernel.invoke(leftoversList, {})).items, [])
    }).pipe(
      withInvocation({ participant: { id: 'agent:builder', kind: 'agent' }, scope: { thread: 'thread-open' }, correlationId: 'cleanup-step-no-tools' }),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
    ),
  )
})
