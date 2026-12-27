import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Schema } from 'effect'
import { WorkstreamFailure, workstreamLink, workstreamStart, workstreamThread } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'
import { makeScratchRepository } from './work-fixture.ts'

const Made = Schema.Struct({ title: Schema.String, project: Schema.String })
const threadsCreate = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  description: 'Creates a thread.',
  input: Made,
  output: Schema.Struct({ id: Schema.String, title: Schema.String }),
})
const threadsArchive = defineOperation({
  id: 'threads.archive',
  kind: 'mutation',
  description: 'Archives a thread.',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ id: Schema.String }),
})

/** The two thread operations the start calls, keeping what they were asked. */
const threads = () => {
  const created: Array<typeof Made.Type> = []
  const archived: Array<string> = []
  const plugin = definePlugin({
    id: 'threads',
    version: '1.0.0',
    operations: [threadsCreate, threadsArchive],
    setup: Effect.succeed([
      contribute(threadsCreate).impl({
        name: 'memory',
        run: input =>
          Effect.sync(() => {
            created.push(input)
            return { id: `t${created.length}`, title: input.title }
          }),
      }),
      contribute(threadsArchive).impl({
        name: 'memory',
        run: ({ thread }) =>
          Effect.sync(() => {
            archived.push(thread)
            return { id: thread }
          }),
      }),
    ]),
  })
  return { created, archived, plugin }
}

/** A link that never holds, whatever the ids: what a full disk or a refusal leaves the start with. */
const failingLink = definePlugin({
  id: 'failing-link',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(workstreamLink).around({
      name: 'refuse',
      wrap: () => () => Effect.fail(new WorkstreamFailure({ message: 'the disk is full', hint: 'Free some space.' })),
    }),
  ]),
})

type Started = Effect.Success<ReturnType<typeof makeKernel>>

const withKernel = <A, E, P extends ReadonlyArray<Plugin<never>>>(plugins: P, use: (kernel: Started, root: string) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const scratch = yield* makeScratchRepository()
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([workstreamPlugin(), ...plugins])
      return yield* use(kernel, scratch.root)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('starting a thread on work', () => {
  it.effect('makes one thread, titled after the first of the work, and links it to all of it', () =>
    Effect.gen(function* () {
      const { created, archived, plugin } = threads()
      yield* withKernel([plugin], (kernel, root) =>
        Effect.gen(function* () {
          const started = yield* kernel.invoke(workstreamStart, { nodes: ['aaaa0001', 'aaaa0002', 'aaaa0001'], root })
          const linked = yield* kernel.invoke(workstreamThread, { threadId: 't1' })

          assert.strictEqual(created.length, 1)
          assert.strictEqual(started.threadId, 't1')
          assert.strictEqual(started.title, linked.nodes.find(node => node.id === 'aaaa0001')?.title)
          assert.deepStrictEqual(linked.nodes.map(node => node.id).toSorted(), ['aaaa0001', 'aaaa0002'])
          assert.deepStrictEqual(archived, [])

          const named = yield* kernel.invoke(workstreamStart, { nodes: ['aaaa0001'], root, title: 'Paint the shed' })
          assert.strictEqual(named.title, 'Paint the shed')
        }),
      )
    }),
  )

  it.effect('makes no thread when one of the ids is unknown', () =>
    Effect.gen(function* () {
      const { created, plugin } = threads()
      yield* withKernel([plugin], (kernel, root) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(kernel.invoke(workstreamStart, { nodes: ['aaaa0001', 'eeee0001'], root }))

          assert.include(refused.message, 'eeee0001')
          assert.deepStrictEqual(created, [])
        }),
      )
    }),
  )

  it.effect('archives the thread it made and names it when the link does not hold', () =>
    Effect.gen(function* () {
      const { archived, plugin } = threads()
      yield* withKernel([plugin, failingLink], (kernel, root) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(kernel.invoke(workstreamStart, { nodes: ['aaaa0001'], root }))

          assert.deepStrictEqual(archived, ['t1'])
          assert.include(refused.message, 'the disk is full; the thread made for it, t1, is archived')
        }),
      )
    }),
  )

  it.effect('says which plugin is missing when threads are off', () =>
    Effect.gen(function* () {
      yield* withKernel([], (kernel, root) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(kernel.invoke(workstreamStart, { nodes: ['aaaa0001'], root }))
          assert.include(refused.message, 'the threads plugin is off')
        }),
      )
    }),
  )
})
