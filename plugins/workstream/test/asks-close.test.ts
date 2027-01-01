import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { workstreamAsksClose } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.close` is the person's move (WH30): it moves an ask to `closed-by-owner` or `declined` and records
 * their words. An agent caller is refused; only the person at the keyboard closes or declines, and a preview (no
 * `apply`) changes no file. A landed ask stays landed until this call.
 */

const asks = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Files: reveal in Finder ^aaaa0001 state:answered answer:#42851 owner:agent',
  '- [ ] Diffs: flat or folder tree ^bbbb0002 state:open owner:person',
].join('\n')

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'plans', 'work', 'asks.md'), asks)

  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db'), file: path.join(root, 'plans', 'work', 'asks.md') }
})

const asAgent = (thread: string): Invocation => ({ participant: { id: 'agent:coder', kind: 'agent' }, scope: { thread }, correlationId: thread })

describe('workstream.asks.close', () => {
  it.effect('refuses an agent caller; the person close moves the state, records the words, and previews by default', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([personOnlyPlugin, workstreamPlugin()])
        const refused = yield* Effect.exit(
          kernel
            .invoke(workstreamAsksClose, { root: scratch.root, id: 'aaaa0001', state: 'closed-by-owner', words: 'done', by: 'owner' })
            .pipe(withInvocation(asAgent('t1'))),
        )
        assert.isTrue(Exit.isFailure(refused), 'an agent may not close an ask')
        assert.match(JSON.stringify(refused), /Ask the person to/u)

        const fs = yield* FileSystem.FileSystem
        const preview = yield* kernel.invoke(workstreamAsksClose, {
          root: scratch.root,
          id: 'aaaa0001',
          state: 'closed-by-owner',
          words: 'yes, compact it',
          answer: '#42852',
          by: 'owner',
        })
        assert.strictEqual(preview.applied, false)
        assert.strictEqual(preview.ask.state, 'closed-by-owner')
        assert.strictEqual(yield* fs.readFileString(scratch.file), asks, 'a preview changes no file')

        const closed = yield* kernel.invoke(workstreamAsksClose, {
          root: scratch.root,
          id: 'aaaa0001',
          state: 'closed-by-owner',
          words: 'yes, compact it',
          answer: '#42852',
          by: 'owner',
          apply: true,
        })
        assert.strictEqual(closed.applied, true)
        assert.strictEqual(closed.ask.state, 'closed-by-owner')
        assert.strictEqual(closed.ask.reason, 'yes, compact it')
        const after = yield* fs.readFileString(scratch.file)
        assert.match(after, /Files: reveal in Finder \^aaaa0001 state:closed-by-owner answer:#42852 owner:agent reason:"yes, compact it"/u)

        const declined = yield* kernel.invoke(workstreamAsksClose, {
          root: scratch.root,
          id: 'bbbb0002',
          state: 'declined',
          words: 'not doing this',
          by: 'owner',
          apply: true,
        })
        assert.strictEqual(declined.ask.state, 'declined')
        assert.strictEqual(declined.ask.claimed, false)
        assert.match(yield* fs.readFileString(scratch.file), /state:declined .*reason:"not doing this"/u)

        const again = yield* Effect.exit(
          kernel.invoke(workstreamAsksClose, { root: scratch.root, id: 'bbbb0002', state: 'closed-by-owner', words: 'oops', by: 'owner', apply: true }),
        )
        assert.isTrue(Exit.isFailure(again), 'a terminal ask does not move again')

        const noBy = yield* Effect.exit(
          kernel.invokeEncoded(workstreamAsksClose.id, { root: scratch.root, id: 'aaaa0001', state: 'closed-by-owner', words: 'x' }),
        )
        assert.isTrue(Exit.isFailure(noBy), 'by: owner is required')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
