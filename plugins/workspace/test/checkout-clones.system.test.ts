import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Tracer } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { checkout, cloneSources } from '../src/checkout.ts'
import { workspacesCreate } from '../src/contracts.ts'
import { executable, initRepo, services, workspaceKernel } from './harness.ts'

// ATTR_CMNEXT_PRIVATESIZE counts the blocks owned by just this file, unlike stat.
const privateBytes = (file: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const probe = `import ctypes, os, sys
attrs = (ctypes.c_uint32 * 6)(5, 0, 0, 0, 0, 8)
data = (ctypes.c_uint32 * 3)()
assert ctypes.CDLL(None).getattrlist(os.fsencode(sys.argv[1]), attrs, data, 12, 33) == 0 and data[0] == 12
print(data[1] + (data[2] << 32))`

    return Number(yield* spawner.string(ChildProcess.make('python3', ['-I', '-c', probe, file], { stdin: 'ignore' })))
  })

describe('JJ checkout contents', () => {
  it.live('shares tracked files on APFS and keeps edits and ignored files private', () =>
    Effect.gen(function* () {
      const { root, jj } = yield* initRepo
      const fs = yield* FileSystem.FileSystem
      const file = 'docs/a sample.pdf'
      const contents = 'tracked\n'.repeat(32768)
      yield* fs.makeDirectory(`${root}/docs`)
      yield* fs.writeFileString(`${root}/${file}`, contents)
      yield* fs.writeFileString(`${root}/.gitignore`, 'local-only\n')
      yield* fs.writeFileString(`${root}/local-only`, 'private')
      yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
      yield* jj.text(['new'], { cwd: root })
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const system = yield* spawner.string(ChildProcess.make('uname', ['-s'], { stdin: 'ignore' }))
      if (system.trim() === 'Darwin') assert.isAbove(yield* privateBytes(`${root}/${file}`), 0)
      const kernel = yield* workspaceKernel()
      const { path: cwd } = yield* kernel.invoke(workspacesCreate, { thread: 'clone', project: root })
      assert.strictEqual(yield* fs.readFileString(`${cwd}/${file}`), contents)
      if (system.trim() === 'Darwin') {
        assert.strictEqual(yield* privateBytes(`${cwd}/${file}`), 0)
      }
      assert.isFalse(yield* fs.exists(`${cwd}/local-only`))
      assert.strictEqual(yield* jj.text(['diff', '--summary'], { cwd }), '')
      yield* fs.writeFileString(`${cwd}/${file}`, 'edited')
      assert.strictEqual(yield* fs.readFileString(`${root}/${file}`), contents)
    }).pipe(Effect.provide(services)),
  )

  it.live('uses the requested tree even when the project has local edits and then respects a sparse parent', () =>
    Effect.gen(function* () {
      const { root, jj } = yield* initRepo
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(`${root}/README.md`, 'local change')
      const kernel = yield* workspaceKernel()
      const { path: cwd } = yield* kernel.invoke(workspacesCreate, { thread: 'other', project: root })
      assert.strictEqual(yield* fs.readFileString(`${cwd}/README.md`), 'base\n')
      assert.strictEqual(yield* jj.text(['diff', '--summary'], { cwd }), '')
      yield* jj.text(['sparse', 'set', '--clear'], { cwd: root })
      const sparse = yield* kernel.invoke(workspacesCreate, { thread: 'sparse', project: root })
      assert.isFalse(yield* fs.exists(`${sparse.path}/README.md`))
      assert.strictEqual(yield* jj.text(['sparse', 'list'], { cwd: sparse.path }), '')
    }).pipe(Effect.provide(services)),
  )

  it.live('clones from the checkout nearest to the wanted commit, not from an old project folder', () =>
    Effect.gen(function* () {
      const { root, jj } = yield* initRepo
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      const [fresh, edited] = [path.join(folder, 'fresh'), path.join(folder, 'edited')]
      const contents = 'newer\n'.repeat(32768)
      yield* jj.text(['workspace', 'add', fresh, '--name', 'fresh', '-r', 'main'], { cwd: root })
      yield* fs.writeFileString(`${fresh}/large`, contents)
      yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: fresh })
      yield* jj.text(['new'], { cwd: fresh })
      yield* jj.text(['workspace', 'add', edited, '--name', 'edited', '-r', 'main'], { cwd: root })
      yield* fs.writeFileString(`${edited}/large`, 'unlanded')
      yield* jj.text(['status'], { cwd: edited })
      assert.isFalse(yield* fs.exists(`${root}/large`))
      const order = yield* cloneSources(jj, { project: root, revision: 'main' })
      assert.deepStrictEqual([order[0], order.at(-1), order.includes(edited)], [fresh, root, false])
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const cwd = path.join(folder, 'near')
      const spans: Array<Tracer.NativeSpan> = []
      const recording = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          spans.push(span)
          return span
        },
      })
      yield* checkout({ jj, spawner, project: root, directory: cwd, name: 'near', revision: 'main' }).pipe(Effect.provideService(Tracer.Tracer, recording))
      assert.strictEqual(yield* fs.readFileString(`${cwd}/large`), contents)
      const system = yield* spawner.string(ChildProcess.make('uname', ['-s'], { stdin: 'ignore' }))
      if (system.trim() !== 'Darwin') return
      assert.strictEqual(yield* privateBytes(`${cwd}/large`), 0)
      assert.deepStrictEqual(Object.fromEntries(spans.find(({ name }) => name === 'workspace clone files')?.attributes ?? []), {
        workspace: 'near',
        sources: order.length,
        filesCompared: 2,
        filesCloned: 2,
        filesLeft: 0,
        clonedMb: 0.2,
      })
    }).pipe(Effect.provide(services)),
  )

  it.live('a source edited before and during the clone never reaches the new workspace', () =>
    Effect.gen(function* () {
      const { root, jj } = yield* initRepo
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      const [source, wrapper] = [path.join(folder, 'source'), path.join(folder, 'edit-before-clone')]
      const names = Array.from({ length: 40 }, (_, index) => `file-${String(index)}`)
      const contents = 'landed\n'.repeat(4096)
      yield* jj.text(['workspace', 'add', source, '--name', 'source', '-r', 'main'], { cwd: root })
      yield* Effect.forEach([...names, 'edited', 'half'], name => fs.writeFileString(`${source}/${name}`, contents), { discard: true })
      yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: source })
      yield* jj.text(['new'], { cwd: source })
      // An edit jj has not seen yet: the checkout still counts as unchanged. Same size, so only the bytes tell.
      yield* fs.writeFileString(`${source}/edited`, contents.replaceAll('landed', 'edited'))
      // The last read before the clone: the source was chosen by then, and one of its files is caught half-written.
      yield* fs.writeFileString(
        wrapper,
        `#!/bin/sh
case " $* " in *" file list "*) printf half > "${source}/half" ;; esac
exec "${yield* executable('jj')}" "$@"
`,
      )
      yield* fs.chmod(wrapper, 0o755)
      // And others keep changing while they are cloned.
      yield* Effect.forEach(
        names,
        name => fs.writeFileString(`${source}/${name}`, 'unlanded').pipe(Effect.andThen(fs.writeFileString(`${source}/${name}`, contents))),
        {
          discard: true,
        },
      ).pipe(Effect.forever, Effect.forkScoped)
      const kernel = yield* workspaceKernel({ command: wrapper })
      const { path: cwd } = yield* kernel.invoke(workspacesCreate, { thread: 'guarded', project: root })
      for (const name of [...names, 'edited', 'half']) assert.strictEqual(yield* fs.readFileString(`${cwd}/${name}`), contents, name)
      assert.strictEqual(yield* jj.text(['diff', '--summary'], { cwd }), '')
      // The script cuts the file at the read before a clone, and only a Mac clones: elsewhere jj writes every file itself.
      const system = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).string(ChildProcess.make('uname', ['-s'], { stdin: 'ignore' }))
      assert.strictEqual(yield* fs.readFileString(`${source}/half`), system.trim() === 'Darwin' ? 'half' : contents)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
