import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workstreamPlugin } from '@notrecode/workstream'
import { workstreamBoard } from '@notrecode/workstream/contracts'
import { WorkSources, type SourceAnswer, type SourceRow, workstreamRows, workstreamSources } from '@notrecode/workstream/sources'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { scratchRepository } from './work-fixture.ts'

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const projectsList = defineOperation({
  id: 'projects.list',
  kind: 'query',
  description: 'The scratch repository and whichever project a test adds beside it.',
  input: Schema.Struct({ images: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({ projects: Schema.Array(Schema.Struct({ path: Schema.String })) }),
})

const inProject = (...roots: ReadonlyArray<string>) =>
  definePlugin({
    id: 'one-project',
    version: '1.0.0',
    operations: [projectsList],
    setup: Effect.succeed([contribute(projectsList).impl({ name: 'one', run: () => Effect.succeed({ projects: roots.map(root => ({ path: root })) }) })]),
  })

/** A plugin workstream has never heard of, with its own words for its states. */
const garden = (read: Effect.Effect<SourceAnswer, unknown>, id = 'garden', title = 'Garden') =>
  definePlugin({
    id,
    version: '1.0.0',
    setup: Effect.succeed([...WorkSources.defineWorkSource({ source: { id, title, icon: 'file', watch: null }, read })]),
  })

const bed = (over: Partial<SourceRow> = {}): SourceRow => ({
  id: 'bed-1',
  ref: 'g:bed-1',
  title: 'Dig the bed',
  state: 'active',
  word: 'Half dug',
  attention: null,
  owner: 'robin',
  at: 5,
  open: { kind: 'garden.beds', params: { bed: 'bed-1' } },
  ...over,
})

/**
 * A project no read can open: its work root is a file, so not one work file of it can be listed. Two of one `folder` are two
 * projects in two folders that share a last name, which is all a person reads of them.
 */
const unreadableProject = (folder?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const besides = yield* fs.makeTempDirectoryScoped()
    const root = folder === undefined ? besides : path.join(besides, folder)
    yield* fs.makeDirectory(root, { recursive: true })
    yield* fs.writeFileString(path.join(root, 'plans'), 'not a folder of work files')

    return root
  })

const withPlugins = <A, E>(
  plugins: ReadonlyArray<Plugin>,
  body: (kernel: KernelShape) => Effect.Effect<A, E>,
  besides: Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path | Scope.Scope> = Effect.succeed([]),
) =>
  Effect.gen(function* () {
    const scratch = yield* scratchRepository
    const projects = [scratch.root, ...(yield* besides)]
    return yield* Effect.gen(function* () {
      return yield* body(yield* makeKernel([exposureBase, workstreamPlugin(), inProject(...projects), ...plugins]))
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the joined work list', () => {
  it.effect('with no other plugin on, holds the board’s own rows and names only its own two sources', () =>
    withPlugins([], kernel =>
      Effect.gen(function* () {
        const board = yield* kernel.invoke(workstreamBoard, { changelog: false })
        const joined = yield* kernel.invoke(workstreamRows, {})
        assert.isAbove(board.rows.length, 0)
        assert.sameMembers(
          joined.rows.map(row => row.id),
          board.rows.map(row => row.key),
        )
        assert.deepStrictEqual(
          joined.sources.map(source => [source.id, source.state]),
          [
            ['work-file', 'complete'],
            ['ask', 'complete'],
          ],
        )
        assert.deepStrictEqual(joined.unplaced, [])
      }),
    ),
  )

  it.effect('shows a row of a plugin it does not know, in that plugin’s word, with the panel that opens it', () =>
    withPlugins([garden(Effect.succeed({ rows: [bed()] }))], kernel =>
      Effect.gen(function* () {
        const joined = yield* kernel.invoke(workstreamRows, {})
        assert.deepStrictEqual(
          joined.rows.find(row => row.source === 'garden'),
          { ...bed(), source: 'garden', lines: [] },
        )
        const alone = yield* kernel.invoke(workstreamRows, { source: 'garden' })
        assert.deepStrictEqual(
          alone.rows.map(row => row.title),
          ['Dig the bed'],
          'one source can be read alone',
        )
        assert.include(
          (yield* kernel.invoke(workstreamSources, {})).map(source => source.id),
          'garden',
        )
      }),
    ),
  )

  it.effect('puts another plugin’s line under the row it speaks of, says when only the row is still open, and counts the rest', () =>
    withPlugins(
      [
        garden(Effect.succeed({ rows: [bed(), bed({ id: 'bed-2', state: 'done' })] })),
        garden(
          Effect.succeed({
            lines: [
              { of: { source: 'garden', id: 'bed-1' }, text: 'Watering over', over: true },
              { of: { source: 'garden', id: 'bed-2' }, text: 'Watering over', over: true },
              { of: { source: 'garden', id: 'hidden' }, text: 'Watering', over: false },
            ],
          }),
          'water',
          'Water',
        ),
      ],
      kernel =>
        Effect.gen(function* () {
          const joined = yield* kernel.invoke(workstreamRows, {})
          assert.deepStrictEqual(
            joined.rows.filter(row => row.source === 'garden').map(row => [row.id, row.lines]),
            [
              ['bed-1', [{ by: 'water', text: 'Watering over, item still open' }]],
              ['bed-2', [{ by: 'water', text: 'Watering over' }]],
            ],
          )
          assert.deepStrictEqual(
            joined.unplaced.map(line => line.of.id),
            ['hidden'],
          )
        }),
    ),
  )

  it.live('goes on without a source that never answers or fails, and says which and what to do', () =>
    withPlugins(
      [garden(Effect.succeed({ rows: [bed()] })), garden(Effect.never, 'slow', 'Slow'), garden(Effect.fail({ hint: 'Sign in again.' }), 'broken', 'Broken')],
      kernel =>
        Effect.gen(function* () {
          const garden = yield* kernel.invoke(workstreamRows, { source: 'garden', waitMs: 5000 })
          assert.strictEqual(garden.rows.length, 1)
          const slow = yield* kernel.invoke(workstreamRows, { source: 'slow', waitMs: 10 })
          assert.deepStrictEqual([slow.sources[0]?.state, slow.sources[0]?.reason], ['failed', 'Slow took longer than 1 s to answer. Retry.'])
          const broken = yield* kernel.invoke(workstreamRows, { source: 'broken' })
          assert.deepStrictEqual([broken.sources[0]?.state, broken.sources[0]?.reason], ['failed', 'Could not read Broken. Sign in again.'])
        }),
    ),
  )

  it.effect('names a project the board could not read, instead of leaving it out of the answer', () =>
    withPlugins(
      [],
      kernel =>
        Effect.gen(function* () {
          const board = yield* kernel.invoke(workstreamBoard, { changelog: false })
          const unreadable = board.projects.filter(project => project.error !== null)
          assert.strictEqual(unreadable.length, 1, 'the board read one project and not the other')
          const name = unreadable[0]?.name ?? ''
          const joined = yield* kernel.invoke(workstreamRows, {})
          const named = joined.sources.filter(status => status.title === name)
          assert.deepStrictEqual(
            named.map(status => status.state),
            ['failed'],
            'the project no read could open is named, once',
          )
          assert.deepStrictEqual(
            named.map(status => status.reason.includes('the work files could not be read')),
            [true],
            'with the reason the board gave',
          )
        }),
      Effect.map(Effect.orDie(unreadableProject()), folder => [folder]),
    ),
  )

  it.effect('names two projects of one folder name apart when neither could be read', () =>
    withPlugins(
      [],
      kernel =>
        Effect.gen(function* () {
          const board = yield* kernel.invoke(workstreamBoard, { changelog: false })
          const unreadable = board.projects.filter(project => project.error !== null)
          assert.deepStrictEqual(
            unreadable.map(project => project.name),
            ['beside', 'beside'],
            'the board read two projects of one name, and neither of them',
          )
          const joined = yield* kernel.invoke(workstreamRows, {})
          const named = joined.sources.filter(status => status.title === 'beside')
          assert.deepStrictEqual(
            named.map(status => status.state),
            ['failed', 'failed'],
            'each one is named, instead of the two folding into one',
          )
          assert.strictEqual(new Set(named.map(status => status.id)).size, 2, 'each with an id of its own')
          assert.deepStrictEqual(
            named.map(status => status.reason.includes('the work files could not be read')),
            [true, true],
            'with the reason the board gave',
          )
        }),
      Effect.map(Effect.orDie(Effect.all([unreadableProject('beside'), unreadableProject('beside')])), folders => folders),
    ),
  )

  it.effect('refuses a source no plugin registers, naming those there are', () =>
    withPlugins([], kernel =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(kernel.invoke(workstreamRows, { source: 'garden' }))
        assert.deepInclude(refused, { _tag: 'WorkSourceUnknown', hint: 'Use one of work-file, ask, or turn that plugin on.' })
      }),
    ),
  )
})
