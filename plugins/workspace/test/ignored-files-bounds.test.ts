import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Ignored } from '../src/ignored-files.ts'
import { makeJj } from '../src/jj.ts'

// Ask rsp719ch (2026-12-21): leftovers.list walked every stale workspace folder whole, ignored scratch trees included,
// holding each path in memory before it compared them with `jj file list`.
describe('ignored files of a stale workspace', () => {
  it.live(
    'a folder over the file limit is a doubt, read only until the limit is passed',
    () =>
      Effect.gen(function* () {
        const realFs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* realFs.makeTempDirectoryScoped({ prefix: 'notrecode-ignored-bounds-' })
        const jj = yield* makeJj({ environment: { JJ_CONFIG: '/dev/null', JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' } })
        yield* jj.text(['git', 'init'], { cwd: root })
        yield* realFs.writeFileString(path.join(root, '.gitignore'), 'scratch/\n')
        yield* Effect.forEach(
          Array.from({ length: 60 }, (_, index) => index),
          index =>
            Effect.gen(function* () {
              const directory = path.join(root, 'scratch', `d${index}`)
              yield* realFs.makeDirectory(directory, { recursive: true })
              yield* Effect.forEach(
                Array.from({ length: 10 }, (_, file) => file),
                file => realFs.writeFileString(path.join(directory, `f${file}.txt`), 'x'),
                {
                  discard: true,
                },
              )
            }),
          { concurrency: 16, discard: true },
        )
        let listed = 0
        const fs: FileSystem.FileSystem = {
          ...realFs,
          readDirectoryEntries: directory => {
            listed++
            return realFs.readDirectoryEntries(directory)
          },
        }

        const result = yield* Ignored.inFolder({ jj, fs, path }, root, { maxFiles: 100 })
        assert.strictEqual(result._tag, 'Doubt')
        assert.include(result._tag === 'Doubt' ? result.reason : '', 'more than 100 files')
        assert.isAtMost(listed, 30, `the walk listed ${listed} directories`)

        const small = yield* Ignored.inFolder({ jj, fs, path }, root, { maxFiles: 1_000 })
        assert.strictEqual(small._tag, 'Checked')
        assert.strictEqual(small._tag === 'Checked' ? small.ignored.length : 0, 600)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live('a picture an agent kept in a build folder of its .tmp notes counts, an installed package there does not', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-ignored-notes-' })
      const jj = yield* makeJj({ environment: { JJ_CONFIG: '/dev/null', JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' } })
      yield* jj.text(['git', 'init'], { cwd: root })
      const write = (file: string) =>
        fs
          .makeDirectory(path.join(root, path.dirname(file)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(path.join(root, file), file.startsWith('.gitignore') ? '.tmp/\nbuild/\nnode_modules/\n' : 'x')))
      yield* Effect.forEach(
        ['.gitignore', '.tmp/card/build/before.png', '.tmp/coverage/after.png', '.tmp/card/node_modules/icons/logo.png', 'build/bundle.js'],
        write,
        { discard: true },
      )

      const found = yield* Ignored.inFolder({ jj, fs, path }, root)
      assert.deepStrictEqual(found, { _tag: 'Checked', ignored: ['.tmp/card/build/before.png', '.tmp/coverage/after.png'] })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a page, a picture or a report in a build folder counts by name, unless a tracked file is its source', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-ignored-builds-' })
      const jj = yield* makeJj({ environment: { JJ_CONFIG: '/dev/null', JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' } })
      yield* jj.text(['git', 'init'], { cwd: root })
      const tracked = ['app/index.html', 'app/public/icons/logo.png', 'app/src/sum.ts', 'themes/koi.webp']
      const made = [
        'app/dist/index.html',
        'app/dist/icons/logo.png',
        'app/dist/assets/koi-KT3oNJ2M.webp',
        'app/dist/assets/index-Ab12Cd34.js',
        'app/coverage/src/sum.ts.html',
        'build/node_modules/pkg/readme.md',
      ]
      const kept = ['app/coverage/council.pdf', 'app/dist/shots/after.png', 'build/council/index.html', 'build/report.md', 'dist/logo-compare.png']
      yield* Effect.forEach(
        ['.gitignore', '.tmp/note.txt', ...tracked, ...made, ...kept],
        file =>
          fs
            .makeDirectory(path.join(root, path.dirname(file)), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(path.join(root, file), file === '.gitignore' ? '.tmp/\nbuild/\ndist/\ncoverage/\nnode_modules/\n' : 'x'))),
        { discard: true },
      )

      const found = yield* Ignored.inFolder({ jj, fs, path }, root)
      assert.deepStrictEqual(found, { _tag: 'Checked', ignored: [...kept, '.tmp/note.txt'] })
      assert.include(Ignored.loss(root, found)?.reason ?? '', '6 ignored files no commit carries (2 pictures, 1 page, 2 reports): app/coverage/council.pdf')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  /** A scratch repository whose `.gitignore` lists the given folders, with the given files written under it. */
  const scratchWith = (ignored: ReadonlyArray<string>, files: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-ignored-named-' })
      const jj = yield* makeJj({ environment: { JJ_CONFIG: '/dev/null', JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' } })
      yield* jj.text(['git', 'init'], { cwd: root })
      yield* fs.writeFileString(path.join(root, '.gitignore'), ignored.map(folder => `${folder}/\n`).join(''))
      yield* Effect.forEach(
        files,
        file => fs.makeDirectory(path.join(root, path.dirname(file)), { recursive: true }).pipe(Effect.andThen(fs.writeFileString(path.join(root, file), 'x'))),
        { discard: true },
      )

      return { root, jj, fs, path }
    })

  it.live('a picture in .cache, a page in target, a note in .turbo, a text and a log in build are named as ignored files', () =>
    Effect.gen(function* () {
      const { root, jj, fs, path } = yield* scratchWith(
        ['.cache', 'target', '.turbo', 'build'],
        ['.cache/shot.png', 'target/criterion/report/index.html', '.turbo/notes.md', 'build/notes.txt', 'build/run.log'],
      )

      const found = yield* Ignored.inFolder({ jj, fs, path }, root)
      assert.deepStrictEqual(found, {
        _tag: 'Checked',
        ignored: ['.cache/shot.png', '.turbo/notes.md', 'build/notes.txt', 'build/run.log', 'target/criterion/report/index.html'],
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the files a build or a tool writes into its folders are not named, and neither is a package under .cache', () =>
    Effect.gen(function* () {
      const { root, jj, fs, path } = yield* scratchWith(
        ['.turbo', '.next', 'target', 'dist', 'build', '.cache'],
        [
          '.turbo/turbo-build.log',
          '.next/server/app/index.html',
          'target/doc/index.html',
          'dist/main.LICENSE.txt',
          'build/CMakeCache.txt',
          '.cache/node_modules/pkg/shot.png',
        ],
      )

      const found = yield* Ignored.inFolder({ jj, fs, path }, root)
      assert.deepStrictEqual(found, { _tag: 'Checked', ignored: [] })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
