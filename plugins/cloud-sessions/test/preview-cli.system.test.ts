import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { makeGit } from '@notrecode/workspace/git'
import { Config, Effect, FileSystem, Path } from 'effect'

const environment = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
}

/**
 * `notre cloud preview` as a person runs it, after turning the experiment on. `codex` and `claude` are two scripts that
 * print a version and note every call, so the test also proves the preview asks them for nothing else.
 * `NOTRECODE_SCREENSHOTS=1` records it in `plugins/cloud-sessions/artifacts/cloud-preview.txt`.
 */
describe('notre cloud preview', () => {
  it.live(
    'says what a start would do and asks each CLI for its version only',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const bin = path.join(dirs.root, 'bin')
        const calls = path.join(dirs.root, 'calls.txt')
        yield* fs.makeDirectory(bin)
        yield* fs.writeFileString(calls, '')
        for (const [name, version] of [
          ['codex', 'codex-cli 0.180.0'],
          ['claude', '2.1.354 (Claude Code)'],
        ]) {
          const file = path.join(bin, `${name}`)
          yield* fs.writeFileString(file, `#!/bin/sh\necho "${name} $*" >> '${calls}'\n[ "$1" = "--version" ] || exit 64\necho '${version}'\n`)
          yield* fs.chmod(file, 0o755)
        }

        const git = yield* makeGit({ environment })
        const run = (...args: ReadonlyArray<string>) => git.text(args, { cwd: dirs.project })
        yield* run('init', '-b', 'main')
        // The machine's own ignore file must not hide a file from this checkout.
        yield* run('config', 'core.excludesFile', '/dev/null')
        yield* dirs.write('app.ts', 'one\n')
        yield* run('add', 'app.ts')
        yield* run('commit', '--no-verify', '-m', 'one')
        yield* run('remote', 'add', 'origin', 'https://github.com/someone/app.git')
        yield* run('update-ref', 'refs/remotes/origin/main', 'HEAD')
        yield* dirs.write('app.ts', 'two\n')
        yield* run('commit', '--no-verify', '-am', 'two')
        yield* dirs.write('.env', 'env-content\n')

        const searchPath = `${bin}:${yield* Config.String('PATH')}`
        const notre = (...args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env: { PATH: searchPath }, columns: 120 })
            assert.isTrue(result.success, `${args.join(' ')}\n${result.output}${result.failure?.message ?? ''}`)

            return result.output
          })
        yield* notre('plugins', 'enable', 'cloud-sessions')
        const output = yield* notre('cloud', 'preview')

        for (const line of [
          '1 commit(s) not pushed',
          'codex 0.180.0',
          'claude 2.1.354',
          '.env · new, not in git · looks like a key',
          'nothing was started or uploaded',
        ])
          assert.include(output, line)
        assert.notInclude(output, 'env-content')
        const asked = (yield* fs.readFileString(calls)).split('\n').filter(line => line !== '')
        assert.deepStrictEqual([...new Set(asked)].sort(), ['claude --version', 'codex --version'])

        yield* recordOutput({
          directory: 'plugins/cloud-sessions/artifacts',
          name: 'cloud-preview',
          command: 'notre cloud preview',
          text: output,
          replace: [
            [dirs.project, '<project>'],
            [dirs.root, '<tmp>'],
          ],
        })

        // More than the 50 names a list shows: 60 new files next to `.env`, 60 branches next to `main`.
        const head = yield* run('rev-parse', 'HEAD')
        for (let index = 0; index < 60; index++) {
          yield* dirs.write(`new-${index}.txt`, 'new\n')
          yield* fs.writeFileString(path.join(dirs.project, '.git', 'refs', 'heads', `idea-${index}`), `${head}\n`)
        }
        const long = yield* notre('cloud', 'preview', '--provider', 'claude')
        for (const line of ['61 file(s) not committed', 'and 11 more not committed', '61 branch(es)', 'history of all its branches (61)', 'and 11 more'])
          assert.include(long, line)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three commands, each booting the CLI runtime in-process.
    60_000,
  )
})
