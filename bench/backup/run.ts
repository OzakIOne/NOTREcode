/**
 * `installation.backup` on a home of hundreds of MB: what it costs, and whether the restored home is byte-equal.
 *
 *   node bench/backup/run.ts [--phase all|generate|backup|restore] [--mb 500] [--root /tmp/mao-backup-bench]
 *
 * The archive is built whole in memory — every included file is read into one `Uint8Array`, tarred and gzipped into a
 * second one — so `installation.backup` on a 500 MB home is the case that decides its peak RSS. This generates such a
 * home, backs it up, restores the archive into a fresh directory and compares every restored file's SHA-256 with the one
 * it came from. A mismatch is a failing run, never a number to read.
 *
 * The home is the shape a real one has after a backup's own exclusions (artifacts, logs, caches, `lkg`, `node_modules`):
 * installed plugin bundles and skills and packs make up `--mb` bytes, a real SQLite database carries the threads, and a
 * 100 MB `artifacts/` tree must stay out of the archive. File contents are seeded pseudo-random bytes, so gzip does its
 * full work and the archive stays near the home's size: that is the upper bound, a home of JSON transcripts compresses
 * several times better and costs less to deflate.
 *
 * `--phase` runs one phase and exits, so each phase gets a fresh process and its own peak RSS; `all` runs them in one
 * process and prints each phase's cost as it goes. Peak RSS is Linux's `VmHWM` for the process (macOS has no `/proc`, so
 * it prints `null` there; `/usr/bin/time -l` records it for the whole run instead).
 */
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel } from '@maocode/kernel'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Stdio } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { installationBackup, installationRestore, local, type ProfileOptions } from '../../packages/runtime/src/index.ts'
import { messagesSend, threadsCreate } from '../../plugins/threads/src/contracts.ts'

// No project: the bench measures one installation home, never this checkout's `.maocode/`.
const profile: ProfileOptions = { pluginLoad: 'off', project: null }

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

const now = () => performance.now()

/** The environment a booted runtime sees: the scratch home and nothing else of this process's own. */
const environment = (variables: Record<string, string>) => Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: variables })))

/** One process lifetime on `home`, as an entry point runs it. */
const session = <A, E>(options: { readonly home: string; readonly use: Effect.Effect<A, E, Kernel> }) =>
  options.use.pipe(Effect.provide(local(profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/** This process's resident set now and its high-water mark, from `/proc/self/status` (kB); `null` off Linux. */
const memory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const status = yield* fs.readFileString('/proc/self/status').pipe(Effect.option)
  if (status._tag === 'None') return { rssMb: null, peakRssMb: null }
  const kb = (field: string) => Number(new RegExp(`^${field}:\\s+(\\d+) kB$`, 'mu').exec(status.value)?.[1] ?? Number.NaN) / 1024
  return { rssMb: Math.round(kb('VmRSS')), peakRssMb: Math.round(kb('VmHWM')) }
})

/**
 * Deterministic pseudo-random bytes: incompressible enough that gzip does its full work and the archive does not hide
 * the home's size. Seeded per file, so two runs generate the same home and a restored file can be compared byte for byte.
 */
const generate = (bytes: number, seed: number) => {
  const out = new Uint8Array(bytes)
  let state = seed >>> 0 || 1
  for (let index = 0; index < bytes; index++) {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    out[index] = 32 + (state % 95)
  }
  return out
}

const megabyte = 1024 * 1024

const threads = 5
const messagesPerThread = 10
const messageBytes = 200 * 1024

const included = (home: string, relative: string) => `${home}/${relative}`

/** Every regular file under `root`, relative to it; `node_modules` is skipped as the backup skips it. */
const walk = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files: Array<string> = []
    const visit = (relative: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const absolute = relative === '' ? root : path.join(root, relative)
        const info = yield* fs.lstat(absolute)
        if (info.type === 'File') return files.push(relative)
        if (info.type !== 'Directory' || path.basename(absolute) === 'node_modules') return
        for (const name of [...(yield* fs.readDirectory(absolute))].sort()) yield* visit(relative === '' ? name : path.join(relative, name))
      })
    if (yield* fs.exists(root)) yield* visit('')
    return files
  })

/** One phase's line: JSON, so a run can be pasted next to the last one. Every phase adds its own fields. */
const report = <T extends { readonly phase: string }>(entry: T): T => {
  console.log(JSON.stringify(entry))
  return entry
}

/** Writes the home the other phases measure: files, an excluded artifacts tree, and a real database with threads. */
const generateHome = Effect.fn('bench backup generate')(function* (options: { readonly home: string; readonly mb: number }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const started = now()
  yield* fs.remove(options.home, { recursive: true, force: true })
  const write = (relative: string, bytes: Uint8Array | string) =>
    Effect.gen(function* () {
      const target = included(options.home, relative)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFile(target, bytes)
    })

  yield* write('config.json', `${JSON.stringify({ secrets: { openai: 'MY_OPENAI_KEY' }, approvals: { mode: 'ask' } }, null, 2)}\n`)
  yield* write('plugins.lock.json', `${JSON.stringify({ version: 1, plugins: {} }, null, 2)}\n`)
  yield* write('trust.json', `${JSON.stringify({ version: 1, projects: {} }, null, 2)}\n`)

  // The bulk: installed plugins' bundles (the one directory a backup takes that grows without a database row), plus
  // skills and packs, so the archive is not one shape.
  const files = options.mb
  for (let index = 0; index < files; index++) {
    const where =
      index % 10 === 0
        ? `skills/skill-${index}/references/bundle.js`
        : index % 7 === 0
          ? `packs/pack-${index}/dist/bundle.js`
          : `plugins/generated-${index % 30}/dist/chunk-${index}.js`
    yield* write(where, generate(megabyte, index + 1))
  }
  // Never in a default archive: the 100 MB an installation's artifacts can reach.
  for (let index = 0; index < 100; index++) yield* write(`artifacts/blob-${index}.bin`, generate(megabyte, 10_000 + index))

  const created = yield* session({
    home: options.home,
    use: Effect.gen(function* () {
      const kernel = yield* Kernel
      for (let index = 0; index < threads; index++) {
        const thread = yield* kernel.invoke(threadsCreate, { title: `bench thread ${index}` })
        for (let message = 0; message < messagesPerThread; message++)
          yield* kernel.invoke(messagesSend, {
            thread: thread.id,
            parts: [{ _tag: 'Text', text: new TextDecoder().decode(generate(messageBytes, index * 1000 + message + 1)) }],
          })
      }
      return threads
    }),
  })
  const ms = Math.round(now() - started)
  return report({ phase: 'generate', ms, threads: created, files, ...(yield* memory) })
})

const backupHome = Effect.fn('bench backup write')(function* (options: { readonly home: string; readonly archive: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(path.dirname(options.archive), { recursive: true })
  const started = now()
  const result = yield* session({ home: options.home, use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationBackup, { out: options.archive })) })
  const ms = Math.round(now() - started)
  return report({
    phase: 'backup',
    ms,
    archiveMb: Math.round((result.bytes / megabyte) * 10) / 10,
    files: result.files,
    databaseMb: Math.round((result.database.bytes / megabyte) * 10) / 10,
    skipped: result.skipped.length,
    sha256: result.sha256,
    ...(yield* memory),
  })
})

/** Restores into `fresh`, then hashes every included file of the source home and the copy it became. */
const restoreHome = Effect.fn('bench backup restore')(function* (options: { readonly home: string; readonly fresh: string; readonly archive: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.remove(options.fresh, { recursive: true, force: true })
  const started = now()
  const plan = yield* session({
    home: options.home,
    use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationRestore, { archive: options.archive, home: options.fresh, confirm: true })),
  })
  const ms = Math.round(now() - started)

  const digest = yield* Digest.Digest
  const sha = (file: string) => Effect.flatMap(fs.readFile(file), bytes => digest.digestHex(Digest.sha256, bytes))
  const directories = ['plugins', 'skills', 'packs']
  const sources = yield* Effect.forEach(directories, directory =>
    Effect.map(walk(path.join(options.home, directory)), files => files.map(file => path.join(directory, file))),
  ).pipe(Effect.map(found => [...found.flat(), 'config.json', 'plugins.lock.json', 'trust.json']))
  // The database is not compared byte for byte: the source has a live WAL and `VACUUM INTO` compacts it. Its integrity is
  // the archive's own manifest check, which `restore` runs over every entry before it writes one (`verified`).
  const checked = yield* Effect.forEach(sources, file =>
    Effect.gen(function* () {
      const to = path.join(options.fresh, file)
      const exists = yield* fs.exists(to).pipe(Effect.orElseSucceed(() => false))
      return { file: `home/${file}`, ok: exists && (yield* sha(path.join(options.home, file))) === (yield* sha(to)) }
    }),
  )
  const mismatched = checked.filter(each => !each.ok).map(each => each.file)
  return report({
    phase: 'restore',
    ms,
    verified: plan.verified,
    applied: plan.applied,
    files: plan.files.length,
    hashed: checked.length,
    mismatched: mismatched.length,
    ...(yield* memory),
    databaseSha256: yield* sha(path.join(options.fresh, 'data', 'maocode.sqlite')).pipe(Effect.orElseSucceed(() => null)),
    mismatchOf: mismatched.slice(0, 5),
  })
})

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const phase = flag(args, '--phase') ?? 'all'
  const mb = Number(flag(args, '--mb') ?? 500)
  const root = flag(args, '--root') ?? '/tmp/mao-backup-bench'
  const home = `${root}/home`
  const fresh = `${root}/fresh`
  const archive = `${root}/archive/maocode-backup.tar.gz`
  const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)
  if (phase === 'all' || phase === 'generate') yield* generateHome({ home, mb }).pipe(Effect.provide(platform), Effect.scoped)
  if (phase === 'all' || phase === 'backup') yield* backupHome({ home, archive }).pipe(Effect.provide(platform), Effect.scoped)
  if (phase === 'all' || phase === 'restore') {
    const restored = yield* restoreHome({ home, fresh, archive }).pipe(Effect.provide(platform), Effect.scoped)
    if (restored.mismatched > 0) yield* Effect.die(new Error(`${restored.mismatched} restored files do not match the originals: ${JSON.stringify(restored)}`))
  }
})

await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
