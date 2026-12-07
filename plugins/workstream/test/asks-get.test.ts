import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { workstreamAsksGet, workstreamLink } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.get` reads one ask back (WH30): its state, who is on the hook, the reply that answered it when the
 * caller passes the messages, the commit that built or landed it and whether trunk holds it, the canonical ask behind a
 * `dupe:`, and the threads linked to it.
 */

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  const body = [
    '---',
    'work: workstream',
    'id: ws102030',
    '---',
    '# Asks',
    '',
    '- [ ] The popover layout ^k7f2m9qa state:answered answer:#42067 owner:agent',
    '- [ ] Popover, again ^a4b5c6d7 state:open dupe:^k7f2m9qa owner:person',
  ]
  yield* fs.writeFileString(path.join(root, 'plans', 'work', 'asks.md'), body.join('\n'))
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') }
})

describe('workstream.asks.get', () => {
  it.effect('reads an ask with its answer message, canonical ask and linked threads', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, workstreamPlugin()])
        yield* kernel.invoke(workstreamLink, { threadId: 't1', root: scratch.root, nodes: ['k7f2m9qa'] })
        const ask = yield* kernel.invoke(workstreamAsksGet, {
          id: 'k7f2m9qa',
          root: scratch.root,
          messages: [{ seq: 42067, text: 'yes, compact it' }],
        })
        assert.strictEqual(ask.text, 'The popover layout')
        assert.strictEqual(ask.state, 'answered')
        assert.strictEqual(ask.answer, '#42067')
        assert.deepStrictEqual(ask.answerMessage, { seq: 42067, text: 'yes, compact it' })
        assert.deepStrictEqual(ask.threads, ['t1'])
        assert.strictEqual(ask.canonical, null)
        assert.strictEqual(ask.claimed, false)

        const paraphrase = yield* kernel.invoke(workstreamAsksGet, { id: 'a4b5c6d7', root: scratch.root })
        assert.strictEqual(paraphrase.canonical, 'k7f2m9qa', 'a dupe: row points at its canonical ask')
        assert.strictEqual(paraphrase.answerMessage, null, 'no messages passed: the id stays, its text is unknown')
        assert.strictEqual(paraphrase.claimed, false)

        const unknown = yield* Effect.exit(kernel.invoke(workstreamAsksGet, { id: 'zzzz9999', root: scratch.root }))
        assert.isTrue(Exit.isFailure(unknown))
        assert.match(JSON.stringify(unknown), /zzzz9999/u)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
