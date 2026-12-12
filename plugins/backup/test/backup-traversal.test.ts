import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { local, type ProfileOptions, type Runtime } from '@maocode/runtime'
import { BackupArchive } from '../src/backup-archive.ts'
import { ArchiveInvalid } from '../src/backup-archive-error.ts'
import { BackupManifest, installationRestorePreview } from '../src/backup-contracts.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * A manifest is data an archive carries, and a restore joins each of its paths onto the target home or data directory.
 * A `path` that is absolute or holds a `..` segment would therefore land outside both, so `plan` has to refuse the
 * archive instead of writing there. Every case below ships the archive entry the manifest names, with the checksum it
 * declares: the path is the only thing wrong with the archive, so a checksum failure cannot stand in for the refusal.
 */

const profile: ProfileOptions = { pluginLoad: 'off' }

/** One process lifetime on `home`, as an entry point runs it. */
const session = <A, E>(options: { readonly home: string; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

const encoder = new TextEncoder()
const mtime = 1_700_000_000

/** A `.tar.gz` whose manifest lists only `entry`, with matching checksums, next to a scratch home to restore into. */
const archiveListing = (entry: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dirs = yield* scratch
    const database = encoder.encode('database bytes')
    const payload = encoder.encode('escaped\n')
    const manifest = {
      format: 'maocode-backup',
      version: 1,
      createdAt: mtime * 1000,
      source: { home: '/other/home', dataDir: '/other/data', sqlite: '/other/data/maocode.sqlite' },
      database: {
        bytes: database.length,
        sha256: yield* BackupArchive.hash(Stream.make(database)),
        migrations: [],
      },
      files: [
        {
          path: entry,
          bytes: payload.length,
          sha256: yield* BackupArchive.hash(Stream.make(payload)),
        },
      ],
      artifacts: false,
      skipped: [],
      excluded: [],
    } satisfies BackupManifest
    const archive = path.join(dirs.home, '..', 'hostile.tar.gz')
    yield* fs.makeDirectory(path.dirname(archive), { recursive: true })
    yield* BackupArchive.write({
      target: archive,
      mtime,
      entries: [
        { path: 'manifest.json', bytes: encoder.encode(`${JSON.stringify(manifest)}\n`) },
        { path: 'database.sqlite', bytes: database },
        { path: entry, bytes: payload },
      ],
    })
    return { archive, home: dirs.home }
  })

/** The refusal, or a failure that names what came instead: a preview that plans a target must not pass as a refusal. */
const refusalOf = (error: unknown) =>
  error instanceof ArchiveInvalid ? Effect.succeed(error) : Effect.fail(new Error(`expected ArchiveInvalid, got: ${String(error)}`))

describe('restoring an archive whose manifest leaves the home', () => {
  for (const entry of ['home/../escape.txt', 'home/plugins/../../escape.txt', 'data/../../escape.txt', '/etc/authorized_keys'])
    it.live(
      `refuses ${entry} instead of planning a target outside the home`,
      () =>
        Effect.gen(function* () {
          const { archive, home } = yield* archiveListing(entry)
          const failure = yield* Effect.flip(session({ home, use: Effect.flatMap(Kernel, kernel => kernel.invoke(installationRestorePreview, { archive })) }))
          const refusal = yield* refusalOf(failure)
          assert.include(refusal.message, entry, 'the refusal names the path it refused')
          assert.isNotEmpty(refusal.hint)
        }).pipe(Effect.scoped, Effect.provide(platform)),
      // Several runtime boots on real SQLite files (one per case).
      10_000,
    )
})
