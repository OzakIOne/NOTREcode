import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { workstreamAsksBuilt, workstreamAsksGet, workstreamLink } from '../src/contracts.ts'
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

  yield* fs.writeFileString(
    path.join(root, 'plans', 'work', 'delivery.md'),
    [
      '---',
      'work: plan',
      'id: p1234567',
      'workstream: ws102030',
      '---',
      '# Delivery',
      '',
      '- [ ] Prepare release ^p1234568',
      '- [x] Draft notes ^p1234569',
    ].join('\n'),
  )

  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') }
})

describe('workstream.asks.get', () => {
  it.effect('a missing id and an ask without revisions start no process even in a jj checkout', () =>
    Effect.gen(function* () {
      const { root, database } = yield* scratchRepository
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(path.join(root, '.jj', 'repo'), { recursive: true })
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      let starts = 0
      const recording = ChildProcessSpawner.ChildProcessSpawner.of({
        ...spawner,
        spawn: command =>
          Effect.suspend(() => {
            starts += 1
            return spawner.spawn(command)
          }),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        starts = 0
        const missing = yield* Effect.exit(kernel.invoke(workstreamAsksGet, { root, id: 'zzzz9999' }))
        assert.isTrue(Exit.isFailure(missing))
        assert.include(JSON.stringify(missing), '"reason":"no-ask"')
        const found = yield* kernel.invoke(workstreamAsksGet, { root, id: 'k7f2m9qa' })
        assert.deepStrictEqual(found.commits, [])
        assert.strictEqual(starts, 0)
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recording), Effect.provide(SqlitePlatform.node({ filename: database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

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
        assert.strictEqual(ask.kind, 'ask')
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
        assert.match(JSON.stringify(unknown), /"reason":"no-ask"/u, 'a page tells an unknown ask from a read that failed')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('reads a plan item with its own location and links without making it an editable ask', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, workstreamPlugin()])
        const input = { root: scratch.root, id: 'p1234568' }
        yield* kernel.invoke(workstreamLink, { root: scratch.root, threadId: 't2', nodes: [input.id] })
        const item = yield* kernel.invoke(workstreamAsksGet, input)
        assert.strictEqual(item.kind, 'item')
        assert.deepStrictEqual([item.title, item.path, item.line], ['Prepare release', 'plans/work/delivery.md', 8])
        assert.deepStrictEqual(item.threads, ['t2'])
        assert.strictEqual(item.state, 'open')
        const ticked = yield* kernel.invoke(workstreamAsksGet, { ...input, id: 'p1234569' })
        assert.isTrue(ticked.kind === 'item' && ticked.checked && ticked.claimed)
        const refused = yield* Effect.exit(kernel.invoke(workstreamAsksBuilt, input))
        assert.isTrue(Exit.isFailure(refused))
        assert.match(JSON.stringify(refused), /"reason":"no-ask"/u)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  /**
   * A message that names many ids asks for each one at once, and most are plan items, not asks. Each lookup read and
   * parsed every work file by itself: 504 lookups in one hour, 487 of them refused, half of them after 2 s (2026-12-24).
   */
  it.effect('thirty ids looked up at once read the work files twice, and one written meanwhile is found', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      const path = yield* Path.Path
      const real = yield* FileSystem.FileSystem
      const asks = path.join(scratch.root, 'plans', 'work', 'asks.md')
      const reading = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      let reads = 0
      // The first read of the work file answers what the file held when it was asked, once the test lets it go on.
      const counted = Layer.succeed(FileSystem.FileSystem, {
        ...real,
        readFileString: (file, encoding) =>
          file === asks
            ? Effect.gen(function* () {
                reads += 1
                const text = yield* real.readFileString(file, encoding)
                yield* Deferred.succeed(reading, undefined)
                yield* Deferred.await(gate)

                return text
              })
            : real.readFileString(file, encoding),
      })
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, workstreamPlugin()])
        const look = (id: string) => Effect.exit(kernel.invoke(workstreamAsksGet, { id, root: scratch.root }))
        const first = yield* Effect.forkChild(look('k7f2m9qa'))
        yield* Deferred.await(reading)
        yield* real.writeFileString(asks, `${yield* real.readFileString(asks)}\n- [ ] Written meanwhile ^n3w4sk55 state:open owner:agent`)
        const unknown = Array.from({ length: 27 }, (_, index) => `zzzz${1000 + index}`)
        const later = yield* Effect.forEach(['n3w4sk55', 'p1234568', ...unknown], id => Effect.forkChild(look(id), { startImmediately: true }))
        yield* Deferred.succeed(gate, undefined)

        assert.isTrue(Exit.isSuccess(yield* Fiber.join(first)))
        const [written, item, ...refused] = yield* Effect.forEach(later, Fiber.join)
        assert.isTrue(written !== undefined && Exit.isSuccess(written), 'an ask written before it was asked for is found')
        assert.isTrue(item !== undefined && Exit.isSuccess(item) && item.value.kind === 'item')
        assert.isTrue(refused.every(Exit.isFailure))
        assert.match(JSON.stringify(refused.at(-1)), /zzzz1026/u, 'each refusal names its own id')
        assert.strictEqual(reads, 2, 'the read under way, and one more for everybody who arrived during it')

        yield* look('k7f2m9qa')
        assert.strictEqual(reads, 3, 'nothing is kept: the next lookup reads the files again')
      }).pipe(Effect.provide(Layer.merge(SqlitePlatform.node({ filename: scratch.database }), counted)))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
