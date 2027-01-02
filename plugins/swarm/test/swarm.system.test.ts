import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { backlogPlugin } from '@notrecode/backlog'
import { backlogCapture } from '@notrecode/backlog/contracts'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { runsPlugin } from '@notrecode/runs'
import { workstreamPlugin } from '@notrecode/workstream'
import { vcsGraphPlugin } from '@notrecode/workspace'
import { makeJj } from '@notrecode/workspace/jj'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { type SwarmPacket, SwarmRefused, swarmPlugin, swarmPlan } from '../src/index.ts'

/** jj has no identity on a fresh machine: the child processes get one explicitly instead of touching the user's config. */
const jjEnvironment = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local', JJ_CONFIG: '/dev/null' }

/** A fresh SQLite file per test, shared by the backlog and the workstream links. */
const database = temporaryDatabase('swarm.db')

const alice = human('alice')

/** A jj repository with a `main` bookmark at a commit and an empty working copy on top: the packet's base is `main`. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const jj = yield* makeJj({ command: 'jj', environment: jjEnvironment })
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-swarm-' })
  yield* jj.text(['git', 'init'], { cwd: root })
  yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* fs.writeFileString(path.join(root, 'src', 'one.ts'), 'export const one = 1\n')
  yield* fs.writeFileString(path.join(root, 'src', 'two.ts'), 'export const two = 2\n')
  yield* fs.writeFileString(
    path.join(root, 'plans', 'work', 'demo.md'),
    '---\nwork: workstream\nid: swrm0001\n---\n\n# Demo\n\n- [ ] Fan out the executor work ^swrmtest\n',
  )
  yield* jj.text(['describe', '-m', 'base'], { cwd: root })
  yield* jj.text(['bookmark', 'create', 'main', '-r', '@'], { cwd: root })
  const base = (yield* jj.text(['log', '-r', '@', '--no-graph', '-T', 'commit_id'], { cwd: root })).trim()
  yield* jj.text(['new'], { cwd: root })

  return { root, base }
})

/** A packet with two disjoint tasks on one landing; every scenario varies one field. */
const packet = (input: { readonly root: string; readonly base: string; readonly extra?: Partial<SwarmPacket> }): SwarmPacket => ({
  version: 1,
  repository: input.root,
  landing: 'main',
  base: input.base,
  spec: 'The repository context every task of this swarm shares, written once.',
  tasks: [
    { key: 'one', prompt: 'Change src/one.ts and prove it.', own: ['src/one.ts'] },
    { key: 'two', prompt: 'Change src/two.ts and prove it.', own: ['src/two.ts'] },
  ],
  ...input.extra,
})

/** One process lifetime over the real plugins: the VCS graph, the backlog, the workstream and the swarm under test. */
const scenario = <A, E>(use: (kernel: KernelShape, scratch: { readonly root: string; readonly base: string }) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const scratch = yield* repository
    const kernel = yield* makeKernelWithBus([
      vcsGraphPlugin({ command: 'jj', environment: jjEnvironment, vcsJj: true }),
      runsPlugin(),
      workstreamPlugin({ roots: ['plans'] }),
      backlogPlugin(),
      swarmPlugin({ maxAgents: 15 }),
    ])
    return yield* use(kernel, scratch)
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, database)), Effect.provideService(CurrentInvocation, alice), Effect.scoped)

/** The refusal a packet gets, asserting it is the typed one a person reads. */
const refused = (kernel: KernelShape, input: SwarmPacket) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(kernel.invoke(swarmPlan, input))

    if (!(failure instanceof SwarmRefused)) throw new Error(`expected a SwarmRefused, got ${failure._tag}`)
    return failure
  })

describe('swarm.plan on a real repository', () => {
  it.effect(
    'plans a valid packet: the layers, one digest, the resolved item and work ids, and no run started',
    () =>
      scenario((kernel, scratch) =>
        Effect.gen(function* () {
          const [item] = yield* kernel.invoke(backlogCapture, { text: 'task: fan out the executor work' })
          if (item === undefined) throw new Error('backlog.capture created no item')
          const input = packet({ ...scratch, extra: { itemId: item.id, workItems: ['swrmtest'] } })
          const planned = yield* kernel.invoke(swarmPlan, input)
          assert.deepStrictEqual(planned.layers, [['one', 'two']])
          assert.deepStrictEqual(planned.startOrder, ['one', 'two'])
          assert.match(planned.digest, /^[0-9a-f]{64}$/u)
          assert.strictEqual(planned.item?.id, item.id)
          assert.deepStrictEqual(
            planned.work.map(node => node.id),
            ['swrmtest'],
          )
          assert.isAbove(planned.estimate.totalInputTokens, planned.estimate.prefixTokens, 'each task adds its suffix')
          const again = yield* kernel.invoke(swarmPlan, input)
          assert.strictEqual(again.digest, planned.digest, 'the same packet digests the same bytes')
        }),
      ),
    30_000,
  )

  it.effect(
    'refuses a stale packet: the landing bookmark is not at the commit the packet pins',
    () =>
      scenario((kernel, scratch) =>
        Effect.gen(function* () {
          const failure = yield* refused(kernel, packet({ ...scratch, base: '0'.repeat(40) }))
          assert.include(failure.message, 'outdated')
          assert.include(failure.message, scratch.base, 'the refusal names the live tip')
          assert.isAbove(failure.hint.length, 0)
        }),
      ),
    30_000,
  )

  it.effect(
    'refuses an itemId no backlog item holds',
    () =>
      scenario((kernel, scratch) =>
        Effect.gen(function* () {
          const failure = yield* refused(kernel, packet({ ...scratch, extra: { itemId: 'b:doesnotexist' } }))
          assert.include(failure.message, 'b:doesnotexist')
          assert.include(failure.hint, 'backlog')
        }),
      ),
    30_000,
  )

  it.effect(
    'refuses a work id no work file holds',
    () =>
      scenario((kernel, scratch) =>
        Effect.gen(function* () {
          const failure = yield* refused(kernel, packet({ ...scratch, extra: { workItems: ['nosuchid'] } }))
          assert.include(failure.message, 'nosuchid')
          assert.include(failure.hint, 'workstream')
        }),
      ),
    30_000,
  )

  it.effect(
    'refuses the packet’s own problems before reading anything',
    () =>
      scenario((kernel, scratch) =>
        Effect.gen(function* () {
          const cyclic = packet({
            ...scratch,
            extra: {
              tasks: [
                { key: 'one', prompt: 'Change src/one.ts.', own: ['src/one.ts'], dependsOn: ['two'] },
                { key: 'two', prompt: 'Change src/two.ts.', own: ['src/two.ts'], dependsOn: ['one'] },
              ],
            },
          })
          const refusedPacket = yield* refused(kernel, cyclic)
          assert.include(refusedPacket.message, 'cycle')
        }),
      ),
    30_000,
  )
})
