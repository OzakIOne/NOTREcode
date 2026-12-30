import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { FolderProcesses } from '../src/folder-processes.ts'
import { services } from './harness.ts'

const twoFolders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-folder-processes-' })
  const folder = path.join(base, 'thread-a')
  const below = path.join(folder, 'src', 'deep')
  // Its name starts with the other folder's name: a comparison without the slash would mix them up.
  const beside = path.join(base, 'thread-ab')
  yield* fs.makeDirectory(below, { recursive: true })
  yield* fs.makeDirectory(beside)

  return { fs, path, spawner, base, folder, below, beside }
})

describe('the processes that work in a workspace folder', () => {
  it.live('names a process whose working folder is below it, and none of the folder beside it', () =>
    Effect.gen(function* () {
      const { fs, spawner, folder, below, beside } = yield* twoFolders
      // `cat` waits on its open input, so it works there until the scope ends.
      const child = yield* spawner.spawn(ChildProcess.make('cat', [], { cwd: below, stdout: 'ignore', stderr: 'ignore' }))
      const found = yield* FolderProcesses.workingIn({ fs, spawner }, folder)
      assert.deepStrictEqual(found, [`cat (process ${child.pid}) works in ${yield* fs.realPath(below)}`])
      assert.deepStrictEqual(yield* FolderProcesses.workingIn({ fs, spawner }, beside), [])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a list that cannot be read counts as a holder, so the folder stays', () =>
    Effect.gen(function* () {
      const { fs, path, spawner, base, folder } = yield* twoFolders
      const noLsof = ChildProcessSpawner.make(() => fs.readFileString(path.join(base, 'no such program')).pipe(Effect.andThen(Effect.never)))
      const [missing, ...rest] = yield* FolderProcesses.workingIn({ fs, spawner: noLsof }, folder)
      assert.deepStrictEqual(rest, [])
      assert.include(missing ?? '', 'nobody can tell which processes work in it')
      // A program that answers nothing: this very process has a working folder, so an empty list was not read.
      const silent = ChildProcessSpawner.make(() => spawner.spawn(ChildProcess.make('true', [])))
      assert.include((yield* FolderProcesses.workingIn({ fs, spawner: silent }, folder)).join(), 'lsof listed none')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a process with an open file below the folder, working elsewhere, is named once as holding it open', () =>
    Effect.gen(function* () {
      const { fs, path, spawner, base, folder, below, beside } = yield* twoFolders
      const file = path.join(below, 'held.txt')
      yield* fs.writeFileString(file, 'x')
      // `tail -f` keeps the file open until the scope ends; its working folder is the parent, outside the folder.
      const holder = yield* spawner.spawn(ChildProcess.make('tail', ['-f', file], { cwd: base, stdout: 'ignore', stderr: 'ignore' }))
      const found = yield* FolderProcesses.workingIn({ fs, spawner }, folder)
      assert.deepStrictEqual(found, [`tail (process ${holder.pid}) has ${yield* fs.realPath(file)} open`])
      assert.deepStrictEqual(yield* FolderProcesses.workingIn({ fs, spawner }, beside), [])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a process that works in the folder and holds a file open there is named once, as working in it', () =>
    Effect.gen(function* () {
      const { fs, path, spawner, folder, below } = yield* twoFolders
      const file = path.join(below, 'held.txt')
      yield* fs.writeFileString(file, 'x')
      const holder = yield* spawner.spawn(ChildProcess.make('tail', ['-f', file], { cwd: below, stdout: 'ignore', stderr: 'ignore' }))
      const found = yield* FolderProcesses.workingIn({ fs, spawner }, folder)
      assert.deepStrictEqual(found, [`tail (process ${holder.pid}) works in ${yield* fs.realPath(below)}`])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  /** A program that prints the given lines the way `lsof -F pcfn` does, then ends with the given code. */
  const answering = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service'], lines: ReadonlyArray<string>, code: number) =>
    ChildProcessSpawner.make(() =>
      spawner.spawn(ChildProcess.make('sh', ['-c', `printf '%s\\n' ${lines.map(line => `'${line}'`).join(' ')}; exit ${String(code)}`])),
    )

  it.live('a list that lsof ends with code 2 counts as unknown', () =>
    Effect.gen(function* () {
      const { fs, spawner, folder } = yield* twoFolders
      const found = yield* FolderProcesses.workingIn({ fs, spawner: answering(spawner, ['p1', 'ccat', 'fcwd', `n${folder}`], 2) }, folder)
      assert.strictEqual(found.length, 1)
      assert.include(found[0] ?? '', 'nobody can tell which processes work in it')
      assert.include(found[0] ?? '', 'lsof ended with 2')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a list that names other processes but not this server counts as unknown', () =>
    Effect.gen(function* () {
      const { fs, spawner, folder } = yield* twoFolders
      const found = yield* FolderProcesses.workingIn({ fs, spawner: answering(spawner, ['p1', 'cinit', 'fcwd', `n${folder}`], 0) }, folder)
      assert.strictEqual(found.length, 1)
      assert.include(found[0] ?? '', 'lsof did not list this server itself')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a list that names this server and ends with code 1 is read as it is', () =>
    Effect.gen(function* () {
      const { fs, spawner, folder } = yield* twoFolders
      const lines = [`p${String(process.pid)}`, 'cnode', 'fcwd', `n${folder}`]
      const found = yield* FolderProcesses.workingIn({ fs, spawner: answering(spawner, lines, 1) }, folder)
      assert.deepStrictEqual(found, [`node (process ${String(process.pid)}) works in ${folder}`])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.live('a file this test process itself holds open in the folder is no holder', () =>
    Effect.gen(function* () {
      const { fs, path, spawner, folder } = yield* twoFolders
      const own = path.join(folder, 'own.txt')
      yield* fs.writeFileString(own, 'x')
      // The test process holds the file open in its own scope: lsof lists it, and it must not count.
      yield* fs.open(own, { flag: 'r' })
      assert.deepStrictEqual(yield* FolderProcesses.workingIn({ fs, spawner }, folder), [])
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
