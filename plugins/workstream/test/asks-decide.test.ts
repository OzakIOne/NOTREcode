import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Exit, FileSystem, Path } from 'effect'
import { workstreamAsksClose, workstreamAsksDecide, workstreamAsksGet } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.decide` records the person's choice on one of an ask's questions (WH30): the option label, the date
 * and who decided, in the ask's own markdown block. Only the person decides; an agent caller is refused. A preview (no
 * `apply`) changes no file, and the answer names an option the ask carries.
 */

const asks = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Remember where each panel kind was last placed ^aaaa0001 state:open owner:person',
  '  - question: Should a panel open where its kind was last placed?',
  '  - option A: Remember the last place per panel kind, per device, with a reset in the chevron',
  '  - option B: Always open at the view declared default',
  '  - recommended: A',
  '- [ ] No options yet ^bbbb0002 state:open owner:person',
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

describe('workstream.asks.decide', () => {
  it.effect('refuses an agent caller, previews by default, then writes the chosen option into the ask block', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([personOnlyPlugin, workstreamPlugin()])
        const fs = yield* FileSystem.FileSystem
        const refused = yield* Effect.exit(
          kernel
            .invoke(workstreamAsksDecide, { root: scratch.root, id: 'aaaa0001', option: 'A', by: 'owner', apply: true })
            .pipe(withInvocation(asAgent('t1'))),
        )
        assert.isTrue(Exit.isFailure(refused), 'an agent may not decide for the person')
        assert.match(JSON.stringify(refused), /Ask the person to/u)

        const preview = yield* kernel.invoke(workstreamAsksDecide, {
          root: scratch.root,
          id: 'aaaa0001',
          option: 'A',
          by: 'owner',
          date: '2026-12-08',
        })
        assert.strictEqual(preview.applied, false)
        assert.strictEqual(preview.ask.state, 'decided')
        assert.deepStrictEqual(preview.ask.questions[0]?.decision, { option: 'A', date: '2026-12-08', by: 'owner' })
        assert.strictEqual(yield* fs.readFileString(scratch.file), asks, 'a preview changes no file')

        const decided = yield* kernel.invoke(workstreamAsksDecide, {
          root: scratch.root,
          id: 'aaaa0001',
          option: 'A',
          by: 'owner',
          date: '2026-12-08',
          apply: true,
        })
        assert.strictEqual(decided.applied, true)
        assert.strictEqual(decided.ask.claimed, false)
        const after = yield* fs.readFileString(scratch.file)
        assert.match(after, /\^aaaa0001 state:decided owner:person/u)
        assert.match(after, /option A: Remember the last place per panel kind, per device, with a reset in the chevron/u)
        assert.include(after, 'decision: A by owner on 2026-12-08')

        const read = yield* kernel.invoke(workstreamAsksGet, { root: scratch.root, id: 'aaaa0001' })
        assert.deepStrictEqual(read.questions[0]?.decision, { option: 'A', date: '2026-12-08', by: 'owner' })

        const closed = yield* kernel.invoke(workstreamAsksClose, {
          root: scratch.root,
          id: 'aaaa0001',
          state: 'closed-by-owner',
          words: 'built in a follow-up',
          by: 'owner',
          apply: true,
        })
        assert.strictEqual(closed.applied, true)
        const closedFile = yield* fs.readFileString(scratch.file)
        assert.match(closedFile, /option B: Always open at the view declared default/u, 'closing keeps the options')
        assert.match(closedFile, /decision: A by owner on 2026-12-08/u, 'closing keeps the decision')
        assert.match(closedFile, /state:closed-by-owner/u)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses an option the ask does not carry, and an ask with no question block', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([personOnlyPlugin, workstreamPlugin()])
        const unknown = yield* Effect.exit(kernel.invoke(workstreamAsksDecide, { root: scratch.root, id: 'aaaa0001', option: 'C', by: 'owner', apply: true }))
        assert.isTrue(Exit.isFailure(unknown), 'C is not one of the ask options')
        assert.match(JSON.stringify(unknown), /A, B/u)
        const noOptions = yield* Effect.exit(kernel.invoke(workstreamAsksDecide, { root: scratch.root, id: 'bbbb0002', option: 'A', by: 'owner', apply: true }))
        assert.isTrue(Exit.isFailure(noOptions), 'an ask with no question block has nothing to decide')
        assert.match(JSON.stringify(noOptions), /no question/u)
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString(scratch.file), asks, 'a refused call changes no file')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
