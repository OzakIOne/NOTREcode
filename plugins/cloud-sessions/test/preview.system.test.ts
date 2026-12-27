import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { accountsList } from '@notrecode/ai-accounts/contracts'
import { harnessVersions } from '@notrecode/ai-accounts/version-contract'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { makeGit } from '@notrecode/workspace/git'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { cloudPreview } from '../src/contracts.ts'
import { cloudSessionsPlugin } from '../src/index.ts'

/** The plugin keeps its record in the installation's database. */
const platform = Layer.provideMerge(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)

const environment = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}

const asKind = (kind: 'agent' | 'human' | 'mcp') =>
  withInvocation({ participant: { id: `${kind}-1`, kind }, scope: { thread: 'thread-1' }, correlationId: 'test' })

/** A real checkout whose `origin/main` is one commit behind: no network, the remote ref is written by hand. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cloud-sessions-' }))
  const root = path.join(dir, 'app')
  const git = yield* makeGit({ environment })
  const run = (...args: ReadonlyArray<string>) => git.text(args, { cwd: root })
  const write = (file: string, text: string) => fs.writeFileString(path.join(root, file), text)

  yield* fs.makeDirectory(path.join(root, 'package'), { recursive: true })
  yield* run('init', '-b', 'main')
  // The machine's own ignore file must not hide a file from this checkout.
  yield* run('config', 'core.excludesFile', '/dev/null')
  yield* write('a.ts', 'one\n')
  yield* write('server.pem', 'pem-content\n')
  yield* run('add', '-A')
  yield* run('commit', '--no-verify', '-m', 'one')
  yield* run('remote', 'add', 'origin', 'https://user:token-value@github.com/someone/app.git')
  yield* run('update-ref', 'refs/remotes/origin/main', 'HEAD')
  yield* write('a.ts', 'two\n')
  yield* run('commit', '--no-verify', '-am', 'two')
  yield* run('branch', 'private-idea')
  yield* write('a.ts', 'three\n')
  yield* write('.env', 'env-content\n')

  const kernelAt = (workspace: string) =>
    makeKernel([
      definePlugin({
        id: 'test-reads',
        version: '0.0.0',
        operations: [workspaceRoot, accountsList, harnessVersions],
        setup: Effect.succeed([
          contribute(workspaceRoot).impl({ name: 'scratch', run: () => Effect.succeed({ root: workspace }) }),
          contribute(accountsList).impl({ name: 'none', run: () => Effect.succeed([]) }),
          contribute(harnessVersions).impl({ name: 'none', run: () => Effect.succeed([]) }),
        ]),
      }),
      cloudSessionsPlugin({ expose: false }),
    ])
  return { fs, path, dir, root, run, kernelAt }
})

describe('cloud.preview on a real checkout', () => {
  it.live('counts what is only here, names files and never prints their content or the remote’s token', () =>
    Effect.gen(function* () {
      const { root, run, kernelAt, fs, path } = yield* setup
      const kernel = yield* kernelAt(root)
      const index = yield* fs.readFile(path.join(root, '.git', 'index'))
      const { code, providers } = yield* kernel.invoke(cloudPreview, {}).pipe(asKind('agent'))

      assert.deepStrictEqual(code.origin, { host: 'github.com', repository: 'someone/app' })
      assert.strictEqual(code.commit, yield* run('rev-parse', 'HEAD'))
      assert.strictEqual(code.branch, 'main')
      assert.isFalse(code.commitOnRemote)
      assert.strictEqual(code.branchOnOrigin, 'different')
      assert.strictEqual(code.unpushedCommits, 1)
      assert.deepStrictEqual(code.branches.names, ['main', 'private-idea'])
      assert.deepStrictEqual(code.trackedSecrets.names, ['server.pem'])
      assert.deepStrictEqual(code.changed.files, [
        { path: '.env', untracked: true, looksSecret: true },
        { path: 'a.ts', untracked: false, looksSecret: false },
      ])
      assert.deepStrictEqual(
        providers.map(each => each.provider),
        ['codex', 'claude'],
      )
      const text = JSON.stringify({ code, providers })
      for (const hidden of ['token-value', 'env-content', 'pem-content']) assert.notInclude(text, hidden)
      assert.deepStrictEqual(yield* fs.readFile(path.join(root, '.git', 'index')), index, 'the check leaves the index alone')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('only the owner acting for themselves names any folder: an agent, an MCP client and a restricted person read the workspace', () =>
    Effect.gen(function* () {
      const { dir, root, path, kernelAt } = yield* setup
      const kernel = yield* kernelAt(path.join(root, 'package'))
      const outside = kernel.invoke(cloudPreview, { path: root })
      const around = kernel.invoke(cloudPreview, {})
      for (const kind of ['agent', 'mcp'] as const) {
        assert.strictEqual((yield* outside.pipe(asKind(kind), Effect.flip))._tag, 'CloudPreviewFailed', kind)
        assert.include(String((yield* around.pipe(asKind(kind), Effect.flip)).message), 'larger than this workspace', kind)
      }
      const restricted = Effect.provideService(CallerGrant, new Set([cloudPreview.id]))
      assert.strictEqual((yield* outside.pipe(asKind('human'), restricted, Effect.flip))._tag, 'CloudPreviewFailed')
      assert.include(String((yield* around.pipe(asKind('human'), restricted, Effect.flip)).message), 'larger than this workspace')
      const person = yield* kernel.invoke(cloudPreview, { path: root }).pipe(asKind('human'))
      assert.strictEqual(person.code.root, root)
      const notGit = yield* kernel.invoke(cloudPreview, { path: dir }).pipe(asKind('human'), Effect.flip)
      assert.include(String(notGit.message), 'not inside a git checkout')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a jj workspace git cannot see is refused, not answered for the repository around it', () =>
    Effect.gen(function* () {
      const { root, path, fs, kernelAt } = yield* setup
      yield* fs.makeDirectory(path.join(root, 'package', '.jj'))
      const kernel = yield* kernelAt(root)
      const refused = yield* kernel.invoke(cloudPreview, { path: 'package' }).pipe(asKind('agent'), Effect.flip)
      assert.include(String(refused.message), 'jj workspace git cannot see')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a caller without the right to read accounts gets an unknown with its reason', () =>
    Effect.gen(function* () {
      const { root, kernelAt } = yield* setup
      const kernel = yield* kernelAt(root)
      const { providers } = yield* kernel
        .invoke(cloudPreview, { provider: 'claude' })
        .pipe(asKind('agent'), Effect.provideService(CallerGrant, new Set([cloudPreview.id])))
      assert.include(providers[0]?.accountsDetail ?? '', 'You have no access to `accounts.list`')
      assert.strictEqual(providers[0]?.cli.supports, 'unknown')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
