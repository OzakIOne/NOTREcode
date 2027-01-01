import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { callersBesides } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { workstreamAsksClose, workstreamAsksDecide, workstreamRestore } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'

const asks = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Files: reveal in Finder ^aaaa0001 state:answered answer:#42851 owner:agent',
].join('\n')

/** What a call answered, in the words of its refusal. */
const answered = <A, E extends { readonly _tag: string }, R>(call: Effect.Effect<A, E, R>) =>
  call.pipe(
    Effect.as({ message: 'allowed', hint: '' }),
    Effect.catch(error =>
      Effect.succeed({
        message: 'reason' in error ? String(error.reason) : 'message' in error ? String(error.message) : String(error._tag),
        hint: 'hint' in error ? String(error.hint) : '',
      }),
    ),
  )

describe('an ask is decided, closed and restored by a person', () => {
  it.effect('every other caller is refused and told to ask, a preview included; the person closes', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const file = path.join(root, 'plans', 'work', 'asks.md')
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, asks)
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([personOnlyPlugin, workstreamPlugin()])
        for (const participant of callersBesides('local')) {
          const calls = {
            close: answered(kernel.invoke(workstreamAsksClose, { root, id: 'aaaa0001', state: 'closed-by-owner', words: 'done', by: 'owner', apply: true })),
            preview: answered(kernel.invoke(workstreamAsksClose, { root, id: 'aaaa0001', state: 'declined', words: 'no', by: 'owner' })),
            decide: answered(kernel.invoke(workstreamAsksDecide, { root, id: 'aaaa0001', words: 'yes', by: 'owner', apply: true })),
            restore: answered(kernel.invoke(workstreamRestore, { root, change: 'none', apply: true })),
          }
          for (const [name, call] of Object.entries(calls)) {
            const refused = yield* call.pipe(withInvocation({ participant, scope: {}, correlationId: 'not-a-person' }))
            assert.match(refused.message, /only a person|Ask the person to/u, `${participant.id} ${name}`)
          }
        }
        assert.strictEqual(yield* fs.readFileString(file), asks, 'a refused call changed nothing')
        const closed = yield* kernel.invoke(workstreamAsksClose, { root, id: 'aaaa0001', state: 'closed-by-owner', words: 'done', by: 'owner', apply: true })
        assert.strictEqual(closed.ask.state, 'closed-by-owner')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
