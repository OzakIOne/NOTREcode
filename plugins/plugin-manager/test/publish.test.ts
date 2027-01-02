import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { PublishPlan } from '../src/contracts.ts'
import { Publish } from '../src/publish.ts'
import { Sources } from '../src/sources.ts'
import { Store } from '../src/store.ts'
import { writeGreeter } from './harness.ts'

/**
 * `notre plugins publish` for the simplest source, GitHub (plans/work/marketplace-plan.md D6): it checks the plugin is
 * ready to share — a valid manifest, a GitHub remote, a clean tree, a version tag — names the one line others install
 * it with, and pushes the tag only when asked.
 */
const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({
    command: 'git',
    args: ['-c', 'user.name=notrecode', '-c', 'user.email=notrecode@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
    cwd,
    hint: 'git is required for this test',
  })

/** A greeter repository whose fetch URL is on GitHub and whose pushes land in a local bare repository. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-publish-' })
  const working = path.join(root, 'greeter')
  const bare = path.join(root, 'bare.git')
  yield* writeGreeter({ directory: working, version: '1.2.0' })
  yield* git(root, 'init', '--quiet', '--bare', bare)
  yield* git(working, 'init', '--quiet', '--initial-branch=main')
  // The tag is annotated, which needs an identity: the repository's own, never the machine's.
  yield* git(working, 'config', 'user.name', 'notrecode')
  yield* git(working, 'config', 'user.email', 'notrecode@example.invalid')
  yield* git(working, 'remote', 'add', 'origin', 'git@github.com:ada/greeter.git')
  yield* git(working, 'remote', 'set-url', '--push', 'origin', bare)
  yield* git(working, 'add', '.')
  yield* git(working, 'commit', '--quiet', '-m', 'greeter 1.2.0')

  return { root, working, bare }
})

/** The plan hashes the tree it publishes: the app's plugin host provides that Digest, so the test provides it too. */
const withDigest = <A, E, R>(effect: Effect.Effect<A, E, R | Digest.Digest>) =>
  Effect.gen(function* () {
    const digest = yield* Layer.build(Digest.layerWebCrypto)
    return yield* effect.pipe(Effect.provideContext(digest))
  })

const planOf = (options: Parameters<typeof Publish.plan>[0]) =>
  Effect.gen(function* () {
    const digest = yield* Layer.build(Digest.layerWebCrypto)
    return yield* Publish.plan(options).pipe(Effect.provideContext(digest))
  })

/** The file a publisher commits: version 1 and one entry per plugin, read through its schema rather than cast. */
const RegistryFile = Schema.Struct({
  version: Schema.Literals([1, 2]),
  plugins: Schema.Array(Schema.Struct({ id: Schema.String, path: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
  packs: Schema.optionalKey(Schema.Array(Schema.Json)),
})
const readRegistry = (text: string) => Schema.decodeUnknownSync(Schema.fromJsonString(RegistryFile))(text)

const checkOf = (plan: PublishPlan, check: string) => plan.checks.find(each => each.check === check)

describe('plugins publish (GitHub)', () => {
  it.live('a clean, untagged plugin names its install line and the tag it still needs; nothing is pushed', () =>
    Effect.gen(function* () {
      const { working, bare } = yield* repository
      const plan = yield* planOf({ path: working, cwd: working, push: false })
      assert.strictEqual(plan.id, 'greeter')
      assert.strictEqual(plan.repository, 'ada/greeter')
      assert.strictEqual(plan.source, 'github:ada/greeter#v1.2.0')
      assert.strictEqual(plan.install, "notre plugins add 'github:ada/greeter#v1.2.0'")
      assert.isTrue(checkOf(plan, 'clean')?.ok)
      assert.isFalse(checkOf(plan, 'tagged')?.ok)
      assert.isFalse(plan.pushed)
      assert.include(plan.next, 'notre plugins publish --push')
      assert.strictEqual(yield* git(bare, 'tag', '--list'), '')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('uncommitted changes block the push and say how to fix them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { working, bare } = yield* repository
      yield* fs.writeFileString(path.join(working, 'NOTES.md'), 'draft\n')
      const plan = yield* planOf({ path: working, cwd: working, push: true })
      assert.isFalse(checkOf(plan, 'clean')?.ok)
      assert.isFalse(plan.pushed)
      assert.include(plan.next, 'commit')
      assert.strictEqual(yield* git(bare, 'tag', '--list'), '')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('--push tags the version and pushes the tag', () =>
    Effect.gen(function* () {
      const { working, bare } = yield* repository
      const plan = yield* planOf({ path: working, cwd: working, push: true })
      assert.isTrue(plan.pushed)
      assert.strictEqual(yield* git(bare, 'tag', '--list'), 'v1.2.0')
      assert.include(plan.next, "notre plugins add 'github:ada/greeter#v1.2.0'")
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('formats the registry entry with the hash the install will check, and previews it without a file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, working } = yield* repository
      const file = path.join(root, 'notrecode.catalog.json')
      const plan = yield* planOf({ path: working, cwd: working, push: false, index: file })
      const integrity = yield* withDigest(Store.contentHash(working))
      assert.deepInclude(plan.entry ?? {}, {
        id: 'greeter',
        name: 'Greeter',
        source: 'github:ada/greeter#v1.2.0',
        version: '1.2.0',
        integrity,
        manifest: 'https://raw.githubusercontent.com/ada/greeter/v1.2.0/notrecode.plugin.json',
      })
      // Without `write` the file is not even created: the entry is the answer, and the index row says preview.
      assert.deepInclude(plan.index ?? {}, { file, action: 'preview', plugins: 1 })
      assert.isFalse(yield* fs.exists(file))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('writes the entry into a registry file, adds it once, and updates it in place', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, working } = yield* repository
      const file = path.join(root, 'notrecode.catalog.json')
      const other = { id: 'other', name: 'Other', description: '', source: 'npm:other@1.0.0', version: '1.0.0' }
      yield* fs.writeFileString(file, `${JSON.stringify({ version: 1, plugins: [other] }, null, 2)}\n`)

      const added = yield* planOf({ path: working, cwd: working, push: false, index: file, write: true })
      assert.deepInclude(added.index ?? {}, { file, action: 'added', plugins: 2 })
      const written = readRegistry(yield* fs.readFileString(file))
      assert.strictEqual(written.version, 2)
      assert.deepStrictEqual(written.plugins.map(entry => entry.id).sort(), ['greeter', 'other'])

      const updated = yield* planOf({ path: working, cwd: working, push: false, index: file, write: true })
      assert.deepInclude(updated.index ?? {}, { action: 'updated', plugins: 2 })
      assert.strictEqual(readRegistry(yield* fs.readFileString(file)).plugins.length, 2)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a plugin in a repository subdirectory is published with its path, and the file is version 2', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-publish-subdir-' })
      const repositoryRoot = path.join(root, 'monorepo')
      const plugin = path.join(repositoryRoot, 'plugins', 'greeter')
      yield* writeGreeter({ directory: plugin, version: '2.0.0' })
      yield* git(root, 'init', '--quiet', '--bare', path.join(root, 'bare.git'))
      yield* git(repositoryRoot, 'init', '--quiet', '--initial-branch=main')
      yield* git(repositoryRoot, 'config', 'user.name', 'notrecode')
      yield* git(repositoryRoot, 'config', 'user.email', 'notrecode@example.invalid')
      yield* git(repositoryRoot, 'remote', 'add', 'origin', 'git@github.com:ada/monorepo.git')
      yield* git(repositoryRoot, 'add', '.')
      yield* git(repositoryRoot, 'commit', '--quiet', '-m', 'greeter 2.0.0')
      const file = path.join(root, 'notrecode.catalog.json')

      const plan = yield* planOf({ path: plugin, cwd: repositoryRoot, push: false, index: file, write: true })
      assert.deepInclude(plan.entry ?? {}, {
        source: 'github:ada/monorepo#v2.0.0',
        path: 'plugins/greeter',
        manifest: 'https://raw.githubusercontent.com/ada/monorepo/v2.0.0/plugins/greeter/notrecode.plugin.json',
      })
      assert.strictEqual(plan.install, "notre plugins add 'github:ada/monorepo#v2.0.0' --path plugins/greeter")
      const written = readRegistry(yield* fs.readFileString(file))
      assert.strictEqual(written.version, 2)
      // The path is in the file, which is what makes the release installable from the registry.
      assert.strictEqual(written.plugins[0]?.path, 'plugins/greeter')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  /** The install line quotes its words. */
  it.live('the install line quotes a folder whose name needs it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-publish-spaced-' })
      const repositoryRoot = path.join(root, 'monorepo')
      const plugin = path.join(repositoryRoot, 'plugins', 'my greeter; echo hi')
      yield* writeGreeter({ directory: plugin, version: '3.0.0' })
      yield* git(root, 'init', '--quiet', '--bare', path.join(root, 'bare.git'))
      yield* git(repositoryRoot, 'init', '--quiet', '--initial-branch=main')
      yield* git(repositoryRoot, 'config', 'user.name', 'notrecode')
      yield* git(repositoryRoot, 'config', 'user.email', 'notrecode@example.invalid')
      yield* git(repositoryRoot, 'remote', 'add', 'origin', 'git@github.com:ada/monorepo.git')
      yield* git(repositoryRoot, 'add', '.')
      yield* git(repositoryRoot, 'commit', '--quiet', '-m', 'greeter 3.0.0')

      const plan = yield* planOf({ path: plugin, cwd: repositoryRoot, push: false })
      assert.strictEqual(plan.install, String.raw`notre plugins add 'github:ada/monorepo#v3.0.0' --path 'plugins/my greeter; echo hi'`)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  /**
   * The gate reads the release bytes, not the working folder (plans/work/plugin-source.md, point 4): a tag, a catalog
   * entry and a push all come after the tree at the commit to be tagged carries the source a person edits.
   */
  it.live('a plugin that carries only built output is refused, and neither a tag nor a registry entry is written', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-publish-bundled-' })
      const working = path.join(root, 'bundled')
      const bare = path.join(root, 'bare.git')
      yield* fs.makeDirectory(path.join(working, 'dist'), { recursive: true })
      yield* fs.writeFileString(
        path.join(working, 'notrecode.plugin.json'),
        JSON.stringify({ id: 'bundled', version: '1.0.0', entry: 'dist/main.js', capabilities: { operations: [], permissions: [] } }),
      )
      yield* fs.writeFileString(path.join(working, 'dist', 'main.js'), 'export default 1\n')
      yield* git(root, 'init', '--quiet', '--bare', bare)
      yield* git(working, 'init', '--quiet', '--initial-branch=main')
      yield* git(working, 'config', 'user.name', 'notrecode')
      yield* git(working, 'config', 'user.email', 'notrecode@example.invalid')
      yield* git(working, 'remote', 'add', 'origin', 'git@github.com:ada/bundled.git')
      yield* git(working, 'remote', 'set-url', '--push', 'origin', bare)
      // Forced: a person's own git settings may ignore `dist` everywhere, and this commit has to carry it.
      yield* git(working, 'add', '--force', '.')
      yield* git(working, 'commit', '--quiet', '-m', 'bundled 1.0.0')
      const file = path.join(root, 'notrecode.catalog.json')

      const refused = yield* Effect.flip(planOf({ path: working, cwd: working, push: true, index: file, write: true }))
      assert.strictEqual(refused._tag, 'PluginOperationFailed')
      if (refused._tag !== 'PluginOperationFailed') return
      assert.include(refused.message, 'Only dist/main.js was supplied.')
      assert.include(refused.hint, 'Include the editable entry such as src/main.ts')
      assert.include(refused.hint, 'notre plugins publish')
      assert.strictEqual(yield* git(working, 'tag', '--list'), '', 'no tag is created')
      assert.strictEqual(yield* git(bare, 'tag', '--list'), '', 'nothing is pushed')
      assert.isFalse(yield* fs.exists(file), 'no registry entry is written')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a tag that already points at another commit is refused, naming the commit it points at', () =>
    Effect.gen(function* () {
      const { working, bare } = yield* repository
      const tagged = yield* git(working, 'rev-parse', 'HEAD')
      yield* git(working, 'tag', '-a', 'v1.2.0', '-m', 'greeter 1.2.0')
      yield* writeGreeter({ directory: working, version: '1.2.0', greeting: 'later' })
      yield* git(working, 'add', '.')
      yield* git(working, 'commit', '--quiet', '-m', 'greeter 1.2.0, reworded')
      const head = yield* git(working, 'rev-parse', 'HEAD')
      assert.notStrictEqual(head, tagged)

      const refused = yield* Effect.flip(planOf({ path: working, cwd: working, push: true }))
      assert.strictEqual(refused._tag, 'PluginOperationFailed')
      if (refused._tag !== 'PluginOperationFailed') return
      assert.include(refused.message, 'v1.2.0')
      assert.include(refused.message, tagged, 'the commit it points at is named')
      assert.include(refused.hint, 'notre plugins publish')
      assert.strictEqual(yield* git(bare, 'tag', '--list'), '', 'nothing is pushed')
      assert.strictEqual(yield* git(working, 'tag', '--list'), 'v1.2.0', 'the tag stays where it was')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a file that is not a registry is refused and left untouched; a remote-less plugin cannot enter one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, working } = yield* repository
      const file = path.join(root, 'config.json')
      yield* fs.writeFileString(file, '{"not":"a catalog"}\n')
      const refused = yield* Effect.flip(planOf({ path: working, cwd: working, push: false, index: file, write: true }))
      assert.include(refused.message, 'not a notrecode.catalog.json')
      assert.strictEqual(yield* fs.readFileString(file), '{"not":"a catalog"}\n')
      yield* git(working, 'remote', 'remove', 'origin')
      const noSource = yield* planOf({ path: working, cwd: working, push: false })
      assert.isNull(noSource.entry)
      const noEntry = yield* Effect.flip(planOf({ path: working, cwd: working, push: false, index: file, write: true }))
      assert.include(noEntry.message, 'GitHub remote')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a repository without a GitHub remote says how to put it there', () =>
    Effect.gen(function* () {
      const { working } = yield* repository
      yield* git(working, 'remote', 'remove', 'origin')
      const plan = yield* planOf({ path: working, cwd: working, push: true })
      assert.isNull(plan.source)
      assert.isFalse(checkOf(plan, 'github')?.ok)
      assert.include(checkOf(plan, 'github')?.fix ?? '', 'gh repo create')
      assert.isFalse(plan.pushed)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
