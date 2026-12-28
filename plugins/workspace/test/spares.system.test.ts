import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { HostLifetime } from '@notrecode/runtime-contracts/services'
import { Effect, FileSystem, Path, Schedule } from 'effect'
import { SqlClient } from 'effect/sql'
import { workspacesCreate, workspacesLanding, workspacesRecipe, workspacesRemove } from '../src/contracts.ts'
import { makePoolStore } from '../src/pool-store.ts'
import { asThread, initGitRepo, initRepo, services, workspaceKernel } from './harness.ts'

/**
 * `workspace.pool` through the operations a thread uses, against real jj: a new thread gets a folder made ahead, and
 * every case the pool does not cover makes a workspace as if there were none.
 */

/** Setup writes its slot and adds a line to `runs`, both ignored, so a test reads who set the folder up and how often. */
const setup = ['printf "%s" "$NOTRECODE_WORKSPACE_SLOT" > slot.log', 'echo "$NOTRECODE_WORKSPACE_PATH" >> runs.log']

const spareRepo = (commands: ReadonlyArray<string> = setup) =>
  Effect.gen(function* () {
    const { root, jj } = yield* initRepo
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(root, '.gitignore'), '*.log\n')
    yield* fs.makeDirectory(path.join(root, '.notrecode'), { recursive: true })
    yield* fs.writeFileString(path.join(root, '.notrecode/workspace.json'), JSON.stringify({ setup: commands }))
    yield* jj.text(['describe', '-m', 'recipe'], { cwd: root })
    yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
    yield* jj.text(['new'], { cwd: root })
    const store = makePoolStore(yield* SqlClient.SqlClient)

    return { root, jj, fs, path, store }
  })

/** A server on a disk with room: a test host's temporary folder may hold less than the pool asks for. */
const serverWith = (pool: Readonly<Record<string, number>>) =>
  workspaceKernel({ pool, freeDiskBytes: () => Effect.succeed(100 * 1024 ** 3) }).pipe(
    Effect.provideService(HostLifetime, { ...HostLifetime.defaultValue(), takesRuns: true }),
  )

type Store = ReturnType<typeof makePoolStore>

/** The keeper works beside the test, and its record is what says that a folder waits. */
const readyIn = (store: Store, count: number) =>
  store.list().pipe(
    Effect.map(folders => folders.filter(folder => folder.state === 'ready')),
    Effect.repeat({ until: folders => folders.length === count, schedule: Schedule.spaced('50 millis') }),
  )

const spareOf = (kernel: KernelShape, project: string) =>
  kernel.invoke(workspacesLanding, { project }).pipe(Effect.map(board => board.projects.find(each => each.project === project)?.spare))

describe('a new thread with spare workspaces', () => {
  it.live(
    'takes the waiting folder, set up again for its own slot, and the next one is made',
    () =>
      Effect.gen(function* () {
        const { root, jj, fs, path, store } = yield* spareRepo()
        const kernel = yield* serverWith({ [root]: 1 })
        const [waiting] = yield* readyIn(store, 1)
        assert.isDefined(waiting)
        assert.strictEqual(yield* fs.readFileString(path.join(waiting.path, 'runs.log')), `${waiting.path}\n`)

        const made = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        assert.deepStrictEqual(
          { name: made.name, path: made.path, base: made.base, vcs: made.vcs, project: made.project },
          { name: waiting.name, path: waiting.path, base: 'main', vcs: 'jj', project: root },
        )
        assert.strictEqual(yield* fs.readFileString(path.join(made.path, 'runs.log')), `${made.path}\n${made.path}\n`)
        const recipe = yield* kernel.invoke(workspacesRecipe, { thread: 't1' })
        assert.isTrue(recipe.applied)
        assert.strictEqual(yield* fs.readFileString(path.join(made.path, 'slot.log')), String(recipe.slot))

        const [next] = yield* readyIn(store, 1)
        assert.isDefined(next)
        assert.notStrictEqual(next.name, made.name)
        assert.deepStrictEqual(yield* spareOf(kernel, root), { size: 1, ready: 1, held: null })

        yield* kernel.invoke(workspacesRemove, { thread: 't1', confirm: true, force: true }).pipe(withInvocation(asThread('t1')))
        assert.isFalse(yield* fs.exists(made.path))
        const known = yield* jj.text(['workspace', 'list', '-T', 'name ++ "\\n"'], { cwd: root, ignoreWorkingCopy: true })
        assert.notInclude(known, made.name)
        assert.include(known, next.name)
      }).pipe(Effect.scoped, Effect.provide(services)),
    // About twenty real jj commands and three checkouts.
    30_000,
  )

  it.live(
    'is made as before when the waiting folder has changes, which stay on disk',
    () =>
      Effect.gen(function* () {
        const { root, fs, path, store } = yield* spareRepo()
        const kernel = yield* serverWith({ [root]: 1 })
        const [waiting] = yield* readyIn(store, 1)
        assert.isDefined(waiting)
        yield* fs.writeFileString(path.join(waiting.path, 'mine.txt'), 'unsaved\n')

        const made = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        assert.strictEqual(made.name, 'thread-t1')
        assert.strictEqual(yield* fs.readFileString(path.join(waiting.path, 'mine.txt')), 'unsaved\n')
      }).pipe(Effect.scoped, Effect.provide(services)),
    30_000,
  )

  it.live(
    'keeps its own folder when it names one, and the spare one goes on waiting',
    () =>
      Effect.gen(function* () {
        const { root, store } = yield* spareRepo()
        const kernel = yield* serverWith({ [root]: 1 })
        const [waiting] = yield* readyIn(store, 1)
        const directory = `${root}-threads/named`
        const made = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root, directory })
        assert.strictEqual(made.path, directory)
        assert.deepStrictEqual(
          (yield* store.list()).map(folder => folder.name),
          [waiting?.name],
        )
      }).pipe(Effect.scoped, Effect.provide(services)),
    30_000,
  )

  it.live(
    'nothing is made ahead without the setting, nor by a process that is no server',
    () =>
      Effect.gen(function* () {
        const { root, store } = yield* spareRepo()
        const off = yield* serverWith({})
        assert.strictEqual((yield* off.invoke(workspacesCreate, { thread: 't1', project: root })).name, 'thread-t1')
        assert.isNull(yield* spareOf(off, root))
        const oneShot = yield* workspaceKernel({ pool: { [root]: 1 } })
        assert.strictEqual((yield* oneShot.invoke(workspacesCreate, { thread: 't2', project: root })).name, 'thread-t2')
        assert.deepStrictEqual(yield* spareOf(oneShot, root), { size: 1, ready: 0, held: null })
        assert.deepStrictEqual(yield* store.list(), [])
      }).pipe(Effect.scoped, Effect.provide(services)),
    30_000,
  )

  it.live(
    'a setup that fails and a git project keep none, and the board says why',
    () =>
      Effect.gen(function* () {
        const failing = yield* spareRepo(['[ "${NOTRECODE_WORKSPACE_PATH#*thread-pool-}" = "$NOTRECODE_WORKSPACE_PATH" ] || exit 3'])
        const git = yield* failing.fs.makeTempDirectoryScoped({ prefix: 'notrecode-spare-git-' })
        yield* Effect.addFinalizer(() => failing.fs.remove(`${git}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
        yield* initGitRepo(git)
        const kernel = yield* serverWith({ [failing.root]: 1, [git]: 1 })
        yield* kernel.invoke(workspacesCreate, { thread: 't1', project: failing.root })
        yield* kernel.invoke(workspacesCreate, { thread: 't2', project: git })
        const heldIn = (project: string) =>
          spareOf(kernel, project).pipe(
            Effect.map(spare => spare?.held?.text ?? ''),
            Effect.repeat({ until: held => held !== '', schedule: Schedule.spaced('50 millis') }),
          )
        assert.include(yield* heldIn(failing.root), 'exit')
        assert.include(yield* heldIn(git), 'one jj repository')
        // The keeper may already be making the next folder: its record leaves once that making fails too.
        assert.deepStrictEqual(
          yield* failing.store.list().pipe(Effect.repeat({ until: folders => folders.length === 0, schedule: Schedule.spaced('50 millis') })),
          [],
        )
        assert.deepStrictEqual(yield* failing.fs.readDirectory(`${failing.root}-threads`), ['thread-t1'])
      }).pipe(Effect.scoped, Effect.provide(services)),
    30_000,
  )
})
