import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workstreamPlugin } from '@notrecode/workstream'
import { workstreamRows, workstreamSources } from '@notrecode/workstream/sources'
import { Effect, FileSystem, Path } from 'effect'
import { sharedList } from '../src/contracts.ts'
import { sharedWorkPlugin } from '../src/plugin.ts'
import { heldRows } from '../src/work-source.ts'

/**
 * The shared tasks this person holds, in the Workstreams list (`workstream.sources`, source `Shared`). A free task and
 * another person's stay on the Shared page: they are nobody's to work on from the list, and taking one is a press there.
 */

const hour = 3_600_000
const now = 1_766_000_000_000
type Listed = typeof sharedList.output.Type

const item = (id: string, title: string, over: Partial<Listed['items'][number]> = {}): Listed['items'][number] => ({
  id,
  title,
  text: '',
  done: false,
  claim: null,
  pullRequest: null,
  canTake: false,
  avatarInitial: null,
  ...over,
})

const listed = (me: Listed['me'], items: Listed['items']): Listed => ({
  _tag: 'List' as const,
  tag: 'invented-list-1',
  version: 3,
  epoch: 'invented-epoch',
  now,
  workspace: 'acme-docs',
  me,
  items,
})

/** One free task, two this person holds, and one another person holds. */
const held = listed({ name: 'sam', role: 'contributor' }, [
  item('ab12cd34', 'Fix the broken links', { canTake: true }),
  item('cd34ef56', 'Write the plugin guide', { claim: { number: 2, holder: 'sam', state: 'taken', endsAt: now + 50 * hour }, avatarInitial: 'S' }),
  item('ef56ab78', 'Speed up the search index', {
    claim: { number: 1, holder: 'sam', state: 'handed-in', endsAt: now + hour },
    pullRequest: 42,
    avatarInitial: 'S',
  }),
  item('pq56rs78', 'Rename the settings page', { claim: { number: 3, holder: 'kim', state: 'taken', endsAt: now + hour }, avatarInitial: 'K' }),
])

/** A list the fixture answers, instead of one read from a service: the join under test is the same one. */
const fixture = (list: Listed) =>
  definePlugin({
    id: 'shared-fixture',
    version: '1.0.0',
    setup: Effect.succeed([contribute(sharedList).impl({ name: 'fixture', strength: 'force', run: () => Effect.succeed(list) })]),
  })

const withPlugins = <A, E>(plugins: ReadonlyArray<Plugin>, body: (kernel: KernelShape) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'joined.db')
    return yield* Effect.gen(function* () {
      return yield* body(yield* makeKernel([workstreamPlugin(), sharedWorkPlugin(), ...plugins]))
    }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the Shared source of the joined work list', () => {
  it('holds this person’s tasks only, in their own word, and leaves free tasks and other people’s out', () => {
    assert.deepStrictEqual(
      heldRows(held, 'sam').map(row => [row.id, row.word, row.owner, row.at]),
      [
        ['cd34ef56', 'Taken', 'sam', now + 50 * hour],
        ['ef56ab78', 'Handed in', 'sam', now + hour],
      ],
    )
    assert.deepStrictEqual(
      heldRows(held, 'kim').map(row => row.id),
      ['pq56rs78'],
    )
    assert.deepStrictEqual(heldRows(listed({ name: 'sam', role: 'contributor' }, []), 'sam'), [])
  })

  it.effect('is registered once this installation joined a shared list, and gone with its plugin', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped()
      const keep = (connection: {
        readonly address: string
        readonly workspace: string
        readonly alias: string
        readonly name?: string
        readonly role?: string
      }) => fs.writeFileString(path.join(home, 'shared-work.json'), JSON.stringify(connection))
      const kept = { address: 'http://localhost:9000', workspace: 'acme-docs', alias: 'secret:TEST' }
      yield* withPlugins([fixture(held)], kernel =>
        Effect.gen(function* () {
          const shared = Effect.map(kernel.invoke(workstreamSources, {}), sources => sources.filter(source => source.id === 'shared'))
          // One listed source replaces the work files' own list, so an installation that never joined must not list this one.
          assert.deepStrictEqual(yield* shared, [], 'never joined')
          yield* keep(kept)
          assert.deepStrictEqual(yield* shared, [], 'connected with a token, which names nobody: it can hold no task')
          yield* keep({ ...kept, name: 'sam', role: 'contributor' })
          assert.deepStrictEqual(yield* shared, [{ id: 'shared', title: 'Shared', icon: 'users', watch: null }], 'joined')
        }),
      ).pipe(Effect.provideService(RuntimeLocations, { home, dataDir: home, project: null }))
      yield* Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'off.db')
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([workstreamPlugin()])
          const sources = yield* kernel.invoke(workstreamSources, {})
          assert.deepStrictEqual(
            sources.filter(source => source.id === 'shared'),
            [],
          )
        }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('puts the held tasks in the list the person reads, and nothing else of the shared list', () =>
    withPlugins([fixture(held)], kernel =>
      Effect.gen(function* () {
        const read = yield* kernel.invoke(workstreamRows, { source: 'shared' })
        assert.deepStrictEqual(read.sources, [{ id: 'shared', title: 'Shared', state: 'complete', reason: '' }])
        assert.deepStrictEqual(
          read.rows.map(row => [row.id, row.source, row.state, row.owner, row.title]),
          [
            ['cd34ef56', 'shared', 'active', 'sam', 'Write the plugin guide'],
            ['ef56ab78', 'shared', 'active', 'sam', 'Speed up the search index'],
          ],
        )
      }),
    ),
  )

  it.effect('a connection that answers no name (made with a token) holds no rows, and says so as complete, not failed', () =>
    withPlugins([fixture(listed({ name: null, role: 'maintainer' }, held.items))], kernel =>
      Effect.gen(function* () {
        const read = yield* kernel.invoke(workstreamRows, { source: 'shared' })
        assert.deepStrictEqual(read.rows, [])
        assert.deepStrictEqual(read.sources, [{ id: 'shared', title: 'Shared', state: 'complete', reason: '' }])
      }),
    ),
  )
})
