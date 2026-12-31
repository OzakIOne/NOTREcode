import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LanderMapAge } from '../src/lander-map-age.ts'
import { callLander } from './call-program.ts'

/**
 * The verdict names a test map main-check stopped refreshing (one-landing-path P16, `map_age_note` in land-git.sh):
 * 2026-12-13, the map froze on Dec 8 and five days of gates ran 221 unrecorded unit files without a word.
 */

const recorded = '0123456789abcdef0123456789abcdef01234567'

const run = (command: string, args: ReadonlyArray<string>, cwd?: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        cwd,
        stdin: 'ignore',
        env: { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
        extendEnv: true,
      }),
    )
    const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode], { concurrency: 'unbounded' })

    return { stdout, code }
  })

describe('LanderMapAge', () => {
  it('names a map with no sha, one the clone lacks, and one past the stale count; a fresh map adds nothing', () => {
    assert.strictEqual(
      LanderMapAge.note({ recorded: undefined, inClone: false, behind: undefined, stale: 20, date: '', foldedAgo: undefined }),
      '; test map has no sha: every unit file is unrecorded',
    )
    assert.strictEqual(
      LanderMapAge.note({ recorded, inClone: false, behind: undefined, stale: 20, date: '', foldedAgo: undefined }),
      '; test map sha 0123456789ab is not in this clone',
    )
    assert.strictEqual(LanderMapAge.note({ recorded, inClone: true, behind: 20, stale: 20, date: '2026-12-08', foldedAgo: undefined }), '')
    assert.strictEqual(LanderMapAge.note({ recorded, inClone: true, behind: undefined, stale: 20, date: '', foldedAgo: undefined }), '')
    assert.strictEqual(
      LanderMapAge.note({ recorded, inClone: true, behind: 21, stale: 20, date: '2026-12-08', foldedAgo: undefined }),
      '; test map 21 commits behind main (0123456789ab, 2026-12-08) and no run was added to it for a day',
    )
  })

  it('adds nothing while runs are folded into the map, however old its sha is', () => {
    const note = (foldedAgo: number) => LanderMapAge.note({ recorded, inClone: true, behind: 300, stale: 20, date: '2026-12-08', foldedAgo })
    assert.strictEqual(note(3_600_000), '')
    assert.include(note(90_000_000), '300 commits behind main')
  })

  it.effect('answers land-git.sh from the command line: map-age-note reads the clone and the map', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lander-map-age-' })
      const work = path.join(root, 'work')
      const map = path.join(root, 'map')
      yield* fs.makeDirectory(map)
      yield* run('git', ['init', '-q', '-b', 'main', work])
      const commit = (message: string) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(work, 'README'), `${message}\n`, { flag: 'a' })
          yield* run('git', ['add', '-A'], work)
          yield* run('git', ['commit', '-qm', message], work)

          return (yield* run('git', ['rev-parse', 'HEAD'], work)).stdout.trim()
        })
      const record = yield* commit('recorded run')
      yield* commit('landing 1')
      yield* commit('landing 2')
      const main = yield* commit('landing 3')
      const lander = (stale: string) => Effect.map(callLander(['map-age-note', work, map, stale]), ({ stdout, code }) => ({ stdout, code }))

      assert.deepStrictEqual(yield* lander('20'), { stdout: '', code: 0 })
      yield* run('git', ['update-ref', 'refs/remotes/origin/main', main], work)
      assert.deepStrictEqual(yield* lander('20'), {
        stdout: '; test map has no sha: every unit file is unrecorded\n',
        code: 0,
      })
      yield* fs.writeFileString(path.join(map, 'sha'), `${record}\n`)
      assert.deepStrictEqual(yield* lander('20'), { stdout: '', code: 0 })
      const date = (yield* run('git', ['log', '-1', '--format=%cs', record], work)).stdout.trim()
      assert.deepStrictEqual(yield* callLander(['map-age-note', work, map, '2'], { cwd: root }), {
        stderr: '',
        stdout: `; test map 3 commits behind main (${record.slice(0, 12)}, ${date}) and no run was added to it for a day\n`,
        code: 0,
      })
      yield* fs.writeFileString(path.join(map, 'sha'), `${recorded}\n`)
      assert.deepStrictEqual(yield* lander('20'), { stdout: '; test map sha 0123456789ab is not in this clone\n', code: 0 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
