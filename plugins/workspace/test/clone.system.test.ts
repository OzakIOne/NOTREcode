import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { threadsPlugin } from '@notrecode/threads'
import { vcsGraphPlugin } from '../src/index.ts'
import { projectsList } from '@notrecode/threads/projects'
import { Effect, FileSystem, Path } from 'effect'
import { projectsClone, projectsCloneProgress } from '../src/clone-contracts.ts'
import { initGitRepo, services, vcsGraphKernel } from './harness.ts'

/**
 * `projects.clone` (owner round 21, the picker's Clone a repository…): a repository becomes a new folder, cloned with jj
 * or git, and a known project. The kernel is what a server started without `--project` loads, so a paired machine with
 * no project of its own still clones.
 */
describe.concurrent('projects.clone', () => {
  it.live('a missing Git gives a recovery step without creating a folder or running an install', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'clone-without-git-' })
      const kernel = yield* makeKernelWithBus([threadsPlugin, vcsGraphPlugin({ git: { command: path.join(parent, 'absent-git') } })])
      const destination = path.join(parent, 'atlas')
      const failed = yield* kernel.invoke(projectsClone, { source: path.join(parent, 'origin'), destination, vcs: 'git' }).pipe(Effect.flip)
      assert.strictEqual(failed._tag, 'CloneFailed')
      if (failed._tag === 'CloneFailed') {
        assert.include(failed.message, 'Git is missing.')
        assert.include(failed.hint, 'check again')
      }
      assert.isFalse(yield* fs.exists(destination))
    }).pipe(Effect.provide(services)),
  )

  const clonesWith = (vcs: 'git' | 'jj') =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const origin = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-clone-origin-' })
      yield* initGitRepo(origin)
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-clone-into-' })
      const kernel = yield* vcsGraphKernel
      const destination = path.join(parent, 'app')
      const cloned = yield* kernel.invoke(projectsClone, { source: origin, destination, vcs })
      assert.strictEqual(cloned.project.path, destination)
      assert.strictEqual(cloned.vcs, vcs)
      assert.strictEqual(yield* fs.readFileString(path.join(destination, 'README.md')), `${path.basename(origin)} base\n`)
      assert.isTrue(yield* fs.exists(path.join(destination, vcs === 'jj' ? '.jj' : '.git')))
      const known = yield* kernel.invoke(projectsList, {})
      assert.include(
        known.projects.map(project => project.path),
        destination,
      )
      assert.deepStrictEqual(yield* kernel.invoke(projectsCloneProgress, { destination }), { progress: null }, 'a finished clone reports nothing')
    }).pipe(Effect.provide(services))

  it.live('clones a repository with git into a new folder and adds it to the known projects', () => clonesWith('git'), 30_000)

  it.live('clones a repository with jj into a new folder and adds it to the known projects', () => clonesWith('jj'), 30_000)

  it.live(
    'refuses a folder that exists, and a failed clone leaves no folder behind',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-clone-into-' })
        const kernel = yield* vcsGraphKernel
        const taken = path.join(parent, 'taken')
        yield* fs.makeDirectory(taken)
        const exists = yield* kernel.invoke(projectsClone, { source: parent, destination: taken, vcs: 'git' }).pipe(Effect.flip)
        assert.strictEqual(exists._tag, 'CloneFailed')
        if (exists._tag === 'CloneFailed') assert.include(exists.message, 'already exists')
        const missing = path.join(parent, 'missing')
        const failed = yield* kernel.invoke(projectsClone, { source: path.join(parent, 'no-such-repo'), destination: missing, vcs: 'git' }).pipe(Effect.flip)
        assert.strictEqual(failed._tag, 'CloneFailed')
        if (failed._tag === 'CloneFailed') assert.isNotEmpty(failed.hint)
        assert.isFalse(yield* fs.exists(missing), 'no half-written folder')
        const known = yield* kernel.invoke(projectsList, {})
        assert.notInclude(
          known.projects.map(project => project.path),
          missing,
        )
      }).pipe(Effect.provide(services)),
    30_000,
  )
})
