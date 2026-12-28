import { assert, it } from '@effect/vitest'
import { FileStamps } from '@notrecode/host'
import { Effect, FileSystem, Path } from 'effect'
import { SnapshotFailed, takeSnapshot } from '../src/index.ts'
import { SnapshotMemo } from '../src/snapshot.ts'
import { platformLayer } from './cluster.ts'

/** The snapshot's own claims, with no worker or socket involved. */
it.live('a snapshot skips ignored directories and refuses a blob whose file changed after it was taken', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-' })
    yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'node_modules', 'ignored'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, '.git'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'src', 'a.txt'), 'one\n')
    yield* fs.writeFileString(path.join(root, 'node_modules', 'ignored', 'index.js'), 'export {}')
    yield* fs.writeFileString(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')

    const snapshot = yield* takeSnapshot(root)
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['src/a.txt'],
    )
    assert.strictEqual(snapshot.bytes, 4)
    const hash = snapshot.manifest[0]?.hash
    assert.isDefined(hash)
    if (hash === undefined) return
    assert.strictEqual(new TextDecoder().decode(yield* snapshot.readBlob(hash)), 'one\n')
    const unknown = yield* Effect.flip(snapshot.readBlob('0000'))
    assert.strictEqual(unknown._tag, 'SnapshotFailed')
    assert.include(unknown.message, 'not part of this snapshot')

    yield* fs.writeFileString(path.join(root, 'src', 'a.txt'), 'two\n')
    const changed = yield* Effect.flip(snapshot.readBlob(hash))
    assert.isTrue(changed instanceof SnapshotFailed)
    assert.include(changed.message, 'changed after the snapshot')
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

/** Credentials and installation state never cross machines: the deny-list skips them wherever they appear. */
it.live('a snapshot skips databases, .env files, credentials and VCS internals', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-denied-' })
    for (const directory of ['src', 'data', '.jj', '.ssh']) yield* fs.makeDirectory(path.join(root, directory), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'notes.txt'), 'kept\n')
    yield* fs.writeFileString(path.join(root, 'src', 'app.mjs'), 'export const app = 1\n')
    for (const [file, content] of [
      ['notrecode.sqlite', 'identity seeds'],
      ['data/app.sqlite', 'rows'],
      ['data/app.sqlite-wal', 'wal'],
      ['app.db', 'rows'],
      ['.env', 'TOKEN=secret'],
      ['.env.local', 'TOKEN=secret'],
      ['id_rsa', '-----BEGIN PRIVATE KEY-----'],
      ['secret.pem', '-----BEGIN PRIVATE KEY-----'],
      ['service.key', 'key material'],
      ['.netrc', 'machine example.com login x password y'],
      ['data/.env.production', 'TOKEN=secret'],
      ['.git', 'gitdir: /elsewhere/.git/worktrees/thread'],
      ['.jj/repo', 'repo'],
      ['.ssh/id_ed25519', '-----BEGIN OPENSSH PRIVATE KEY-----'],
    ] as const)
      yield* fs.writeFileString(path.join(root, file), content)

    const snapshot = yield* takeSnapshot(root)
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['notes.txt', 'src/app.mjs'],
    )
    assert.strictEqual(snapshot.bytes, 'kept\n'.length + 'export const app = 1\n'.length)
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

it.live('a caller can narrow the snapshot to its VCS inventory without overriding safety exclusions', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-inventory-' })
    for (const directory of ['src', 'unlisted', 'node_modules']) yield* fs.makeDirectory(path.join(root, directory))
    for (const file of ['src/work-in-progress.ts', 'unlisted/generated.ts', 'node_modules/module.js', '.env.local'])
      yield* fs.writeFileString(path.join(root, file), 'not on the worker yet')
    const snapshot = yield* takeSnapshot(root, { files: ['src/work-in-progress.ts', 'node_modules/module.js', '.env.local', '../outside'] })
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['src/work-in-progress.ts'],
    )
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

/** A snapshot that would carry the installation home is refused, never quietly filtered. */
it.live('a snapshot refuses a root that is, is inside, or contains the NOTREcode home', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-home-' })
    const home = path.join(parent, 'home')
    const inside = path.join(home, 'workspace')
    const sibling = path.join(parent, 'project')
    for (const directory of [home, inside, sibling]) yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(home, 'config.json'), '{}')
    yield* fs.writeFileString(path.join(sibling, 'notes.txt'), 'kept\n')

    for (const root of [home, inside, parent]) {
      const refused = yield* Effect.flip(takeSnapshot(root, { notrecodeHome: home }))
      assert.strictEqual(refused._tag, 'SnapshotFailed')
      assert.include(refused.message, 'NOTREcode home')
      assert.include(refused.hint, 'workspace')
    }

    const allowed = yield* takeSnapshot(sibling, { notrecodeHome: home })
    assert.deepStrictEqual(
      allowed.manifest.map(entry => entry.path),
      ['notes.txt'],
    )
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

it.live('a cold transfer reads stable small files once and still refuses a changed file', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const file = path.join(root, 'one')
    yield* fs.writeFileString(file, 'original')
    const changed = path.join(root, 'two')
    yield* fs.writeFileString(changed, 'second')
    let reads = 0
    const snapshot = yield* takeSnapshot(root, { memo: new SnapshotMemo(0), transfer: new Map() }).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        readFile: name => Effect.suspend(() => ((reads += 1), fs.readFile(name))),
      }),
    )
    const hash = snapshot.manifest[0]?.hash ?? ''
    assert.strictEqual(reads, 2)
    assert.strictEqual(new TextDecoder().decode(yield* snapshot.readBlob(hash)), 'original')
    assert.strictEqual(reads, 2, 'sending the stable file needs no third read')
    yield* fs.writeFileString(changed, 'different')
    yield* Effect.flip(snapshot.readBlob(snapshot.manifest[1]?.hash ?? ''))
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

/** Two files, and a snapshot that says which of them it read. */
const remembering = Effect.fn('snapshot test remembering')(function* (racyWindowMillis: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-snapshot-memo-' })
  yield* fs.writeFileString(path.join(root, 'a.txt'), 'one')
  yield* fs.writeFileString(path.join(root, 'b.txt'), 'two')
  const memo = new SnapshotMemo(racyWindowMillis)
  const take = Effect.gen(function* () {
    const reads: Array<string> = []
    const counting: FileSystem.FileSystem = {
      ...fs,
      readFile: file => {
        reads.push(path.basename(file))
        return fs.readFile(file)
      },
    }
    const snapshot = yield* takeSnapshot(root, { memo }).pipe(Effect.provideService(FileSystem.FileSystem, counting))
    const fresh = yield* takeSnapshot(root)
    assert.deepStrictEqual(snapshot.manifest, fresh.manifest)
    assert.strictEqual(snapshot.id, fresh.id)

    return reads.toSorted()
  })

  return { fs, take, file: (name: string) => path.join(root, name) }
})

/** Every case also compares the remembered manifest with one that read every file. */
it.live('a second snapshot reads only what changed: content of the same length, a new mode, a new and a removed file', () =>
  Effect.gen(function* () {
    const { fs, take, file } = yield* remembering(0)
    assert.deepStrictEqual(yield* take, ['a.txt', 'b.txt'])
    assert.deepStrictEqual(yield* take, [])

    yield* fs.writeFileString(file('a.txt'), 'ONE')
    assert.deepStrictEqual(yield* take, ['a.txt'])
    yield* fs.chmod(file('b.txt'), 0o755)
    assert.deepStrictEqual(yield* take, ['b.txt'])
    yield* fs.writeFileString(file('c.txt'), 'three')
    assert.deepStrictEqual(yield* take, ['c.txt'])
    yield* fs.remove(file('a.txt'))
    assert.deepStrictEqual(yield* take, [])
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

it.live('a write that sets the old file time back is still read', () =>
  Effect.gen(function* () {
    const { fs, take, file } = yield* remembering(0)
    const long = new Date(1_700_000_000_000)
    yield* fs.utimes(file('a.txt'), long, long)
    yield* take
    yield* fs.writeFileString(file('a.txt'), 'ONE')
    yield* fs.utimes(file('a.txt'), long, long)
    assert.deepStrictEqual(yield* take, ['a.txt'])
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

it.live('a file behind a link is read every time, since the link itself does not change', () =>
  Effect.gen(function* () {
    const { fs, take, file } = yield* remembering(0)
    const outside = yield* fs.makeTempFileScoped()
    yield* fs.writeFileString(outside, 'before')
    yield* fs.symlink(outside, file('link.txt'))
    yield* take
    yield* fs.writeFileString(outside, 'after!')
    yield* take
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)

it.live('a file read moments after its last write, or on a host without stamps, is read again', () =>
  Effect.gen(function* () {
    const recent = yield* remembering(600_000)
    yield* recent.take
    assert.deepStrictEqual(yield* recent.take, ['a.txt', 'b.txt'])

    const blind = yield* remembering(0)
    yield* blind.take
    assert.deepStrictEqual(yield* blind.take.pipe(Effect.provide(FileStamps.layerNone)), ['a.txt', 'b.txt'])
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)
