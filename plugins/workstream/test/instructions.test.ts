import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { instructionsResolve } from '@notrecode/instructions/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import type { WorkstreamOptions } from '../src/contracts.ts'
import { putOffInstructions } from '../src/instructions.ts'
import { workstreamPlugin } from '../src/plugin.ts'

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** The instruction files of a directory that has none, so a resolution holds only what plugins add. */
const instructionsBase = definePlugin({
  id: 'instructions-base',
  version: '1.0.0',
  operations: [instructionsResolve],
  setup: Effect.succeed([
    contribute(instructionsResolve).impl({
      name: 'base',
      strength: 'default',
      run: input => Effect.succeed({ workspaceRoot: input.cwd, documents: [] }),
    }),
  ]),
})

const resolved = (options: WorkstreamOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, uiHostPlugin(), instructionsBase, workstreamPlugin(options)])
      const { documents } = yield* kernel.invoke(instructionsResolve, { cwd: root })

      return documents
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'workstream.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the workstream instructions', () => {
  it.effect('tell every agent to record the work it puts off and mark the work it finished, and name the operations that do it', () =>
    Effect.gen(function* () {
      const documents = yield* resolved({})
      assert.deepStrictEqual(
        documents.map(document => [document.path, document.scope, document.content, document.reason, document.tools]),
        [['notrecode:workstream', 'global', putOffInstructions, { _tag: 'Contributed', plugin: 'workstream' }, ['workstream.asks.capture', 'workstream.link']]],
      )
      for (const said of [
        'before the turn ends',
        'waits on is a link, not words',
        'wait: false',
        'waits:<id>',
        'freed',
        'what starts it again',
        'the words of the person who asked',
        'name its proof',
        'workstream.asks.capture',
        'workstream.link',
        'workstream.board',
        'workstream.asks.built',
      ])
        assert.include(putOffInstructions, said)
    }),
  )

  it.effect('stay out of a thread with `instructions: false`', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* resolved({ instructions: false }), [])
    }),
  )
})
