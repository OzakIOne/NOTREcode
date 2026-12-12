import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, makeKernel } from '@notrecode/kernel'
import { toolsExposed } from '@notrecode/mcp/contracts'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { defineWorkBackend, workstreamPlugin } from '@notrecode/workstream'
import { type BackendApplyInput, workstreamBackends, workstreamSync } from '@notrecode/workstream/contracts'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * B1 of plans/work/workstream-backends.md: the tracker seam. A backend registered as a contribution is listed by
 * `workstream.backends`, receives one `Projection` per work node the window changed, and a sync called without
 * `dryRun: false` writes nothing and only lists the calls it would make.
 */

/** The mcp plugin's exposure registry, the way the other workstream tests mount it: `[ ]` until a backend plugin marks one. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** One registered backend that keeps what it was handed, and records a write only when the sync lets it write. */
const memoryBackend = (received: Array<BackendApplyInput>, written: Array<BackendApplyInput>) =>
  definePlugin({
    id: 'memory-backend',
    version: '1.0.0',
    setup: Effect.succeed([
      ...defineWorkBackend({
        backend: { id: 'memory', kind: 'github' },
        run: input =>
          Effect.sync(() => {
            received.push(input)
            if (!input.dryRun) written.push(input)
            return {
              calls: input.projections.map(projection => ({
                backend: 'memory',
                nodeId: projection.nodeId,
                action: 'update' as const,
                remoteId: `issue-${projection.nodeId}`,
              })),
              remote: input.projections.map(projection => ({
                remoteId: `issue-${projection.nodeId}`,
                url: `https://example.invalid/issues/${projection.nodeId}`,
                assignee: null,
                priority: null,
                title: projection.title,
                checklistText: '',
              })),
            }
          }),
      }),
    ]),
  })

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped()
  const config = path.join(root, '..', `${path.basename(root)}-jj.toml`)
  yield* fs.writeFileString(config, 'user.name = "Test"\nuser.email = "test@example.invalid"\n')
  const jj = (...args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make('jj', args, { cwd: root, stdin: 'ignore', env: { JJ_CONFIG: config }, extendEnv: true }))
        const [stdout] = yield* Effect.all([Stream.decodeText(handle.stdout).pipe(Stream.mkString), Stream.decodeText(handle.stderr).pipe(Stream.mkString)], {
          concurrency: 2,
        })
        assert.strictEqual(Number(yield* handle.exitCode), 0, `jj ${args.join(' ')}`)
        return stdout.trim()
      }),
    )
  const write = (name: string, lines: ReadonlyArray<string>) =>
    Effect.flatMap(fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true }), () =>
      fs.writeFileString(path.join(root, 'plans', 'work', name), lines.join('\n')),
    )
  yield* jj('git', 'init')
  yield* write('web.md', ['---', 'work: workstream', 'id: ws000001', '---', '# Web parity'])
  yield* write('files.md', [
    '---',
    'work: plan',
    'id: pn000001',
    'workstream: ws000001',
    '---',
    '# Files panel',
    '- [ ] Highlight ^aaaa0001',
    '- [ ] Edit ^aaaa0002',
  ])
  yield* write('terminal.md', ['---', 'work: plan', 'id: pn000002', 'workstream: ws000001', '---', '# Terminal', '- [ ] Paste ^bbbb0001'])
  yield* jj('commit', '-m', 'docs(work): the files and terminal plans')
  yield* jj('bookmark', 'create', 'base', '-r', '@-')
  yield* write('files.md', [
    '---',
    'work: plan',
    'id: pn000001',
    'workstream: ws000001',
    '---',
    '# Files and search',
    '- [x] Highlight ^aaaa0001',
    '- [ ] Edit ^aaaa0002',
    '- [ ] Search ^aaaa0003',
  ])
  yield* write('terminal.md', [
    '---',
    'work: plan',
    'id: pn000002',
    'workstream: ws000001',
    '---',
    '# Terminal',
    '- [ ] Paste ^bbbb0001',
    '- [ ] Split ^bbbb0002',
  ])
  yield* jj('commit', '-m', 'feat(files): highlight and search\n\nWork-Done: aaaa0001\nWork-Item: aaaa0002\nChangelog: Files highlights and searches.')
  yield* jj('bookmark', 'create', 'main', '-r', '@-')
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db') }
})

/** One sync of the fixture's window from base to main, and what the registered backend and the caller saw. */
const sync = (options: { readonly dryRun?: boolean }) =>
  Effect.gen(function* () {
    const scratch = yield* scratchRepository
    const received: Array<BackendApplyInput> = []
    const written: Array<BackendApplyInput> = []
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, workstreamPlugin(), memoryBackend(received, written)])
      const backends = yield* kernel.invoke(workstreamBackends, {})
      const window = { root: scratch.root, from: 'base', to: 'main' }
      const result = yield* kernel.invoke(workstreamSync, options.dryRun === undefined ? window : { ...window, dryRun: options.dryRun })
      return { backends, result, received, written }
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('workstream tracker backend seam', () => {
  it.effect('hands one Projection per changed node to a registered backend and previews its calls, writing nothing', () =>
    Effect.gen(function* () {
      const { backends, result, received, written } = yield* sync({})
      assert.deepStrictEqual(backends, [{ id: 'memory', kind: 'github' }], 'the registered backend is listed')
      assert.strictEqual(result.dryRun, true, 'dryRun defaults to true')
      assert.deepStrictEqual(
        result.projections.map(projection => [projection.nodeId, projection.title, projection.status]),
        [
          ['pn000001', 'Files and search', 'partial'],
          ['pn000002', 'Terminal', 'open'],
        ],
        'one Projection per work node the window changed, the untouched workstream file left out',
      )
      assert.deepStrictEqual(
        result.projections[0]?.checklist.map(item => [item.id, item.checked]),
        [
          ['aaaa0001', true],
          ['aaaa0002', false],
          ['aaaa0003', false],
        ],
        'a box a landed Work-Done ticked reads done, an item only advanced does not',
      )
      assert.deepStrictEqual(
        result.calls.map(call => [call.backend, call.nodeId, call.action]),
        [
          ['memory', 'pn000001', 'update'],
          ['memory', 'pn000002', 'update'],
        ],
        'the preview lists the calls the backend would make',
      )
      assert.strictEqual(result.remote.length, 2, 'the remote state the backend read rides along')
      assert.deepStrictEqual(
        received.map(input => input.dryRun),
        [true],
        'the backend was asked once, dry',
      )
      assert.deepStrictEqual(written, [], 'a sync without dryRun: false writes nothing')
    }),
  )

  it.effect('writes only when the sync passes dryRun: false', () =>
    Effect.gen(function* () {
      const { result, received, written } = yield* sync({ dryRun: false })
      assert.strictEqual(result.dryRun, false)
      assert.deepStrictEqual(
        written.map(input => input.projections.map(projection => projection.nodeId)),
        [['pn000001', 'pn000002']],
        'dryRun: false is the one way a backend writes',
      )
      assert.deepStrictEqual(
        received.map(input => input.dryRun),
        [false],
      )
    }),
  )
})
