import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Ref, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { version as cliVersion } from '../src/version.ts'
import { recordOutput } from './harness.ts'

const root = new URL('../../../', import.meta.url)

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

const exec = (command: string, args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd: options.cwd, env: options.env, extendEnv: true, stdin: 'ignore' }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      return { stdout, stderr, exitCode: Number(exitCode) } satisfies Ran
    }),
  )

const Status = Schema.fromJsonString(
  Schema.Struct({
    current: Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        source: Schema.NullOr(Schema.Unknown),
        migrations: Schema.Array(Schema.Struct({ plugin: Schema.String, id: Schema.String })),
        checks: Schema.Array(Schema.Struct({ name: Schema.String, ok: Schema.Boolean })),
      }),
    ),
    versions: Schema.Array(Schema.String),
  }),
)
const Registry = Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String })))

describe('mao lkg (built bundle, real processes)', () => {
  it.live(
    'promotes through the gate, refuses broken and too-old builds, rolls back, launches from the store and falls back on a boot crash',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const tmp = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-lkg-' })
          const home = path.join(tmp, 'home')
          // Every command runs from a directory outside the checkout: nothing may resolve from the working tree.
          const elsewhere = path.join(tmp, 'elsewhere')
          yield* fs.makeDirectory(elsewhere, { recursive: true })
          const env = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: elsewhere, NOTRECODE_LKG_ROOT: '', NOTRECODE_LKG_ID: '', MAO_PROJECT: '', NO_COLOR: '1' }
          const transcript = yield* Ref.make('')
          // Long JSON results are cut after a few lines: the artifact shows the session, the assertions check the content.
          const clipped = (stdout: string) => {
            const lines = stdout.split('\n')
            return lines.length <= 12 ? stdout : `${lines.slice(0, 6).join('\n')}\n… (${lines.length - 7} more lines)\n`
          }
          const log = (shown: string, ran: Ran) =>
            Ref.update(transcript, text => `${text}$ ${shown}\n${clipped(ran.stdout)}${ran.stderr.replaceAll(/^\s+at .*\n/gmu, '')}[exit ${ran.exitCode}]\n\n`)

          const dist = path.join(tmp, 'dist')
          const built = yield* exec('node', [path.join(project, 'apps/cli/build.ts'), '--out-dir', dist, '--no-binaries'], { cwd: project, env: {} })
          assert.strictEqual(built.exitCode, 0, built.stderr)

          const runBundle = (bundle: string, args: ReadonlyArray<string>, label = 'mao') =>
            Effect.tap(exec('node', [path.join(bundle, 'mao.mjs'), ...args], { cwd: elsewhere, env }), ran => log(`${label} ${args.join(' ')}`, ran))
          const mao = (...args: ReadonlyArray<string>) => runBundle(dist, args)
          const status = Effect.flatMap(exec('node', [path.join(dist, 'mao.mjs'), 'lkg', 'status', '--json'], { cwd: elsewhere, env }), ran =>
            Schema.decodeUnknownEffect(Status)(ran.stdout),
          )

          yield* mao('lkg', 'status')
          // Live data the gate must carry over: one thread, so the database and its migrations exist.
          assert.strictEqual((yield* mao('threads', 'new', 'kept across builds')).exitCode, 0)

          // 1. A working build passes every check and becomes current.
          const first = yield* mao('lkg', 'promote', '--from', dist)
          assert.strictEqual(first.exitCode, 0, first.stderr)
          const afterFirst = yield* status
          const id1 = afterFirst.current?.id ?? ''
          assert.match(id1, new RegExp(`^${cliVersion}-[0-9a-f]{12}$`, 'u'))
          assert.deepStrictEqual(
            afterFirst.current?.checks.map(check => `${check.name}:${check.ok}`),
            ['boots:true', 'ops:true', 'storage:true', 'serve:true', 'migrations:true'],
          )
          assert.isTrue((afterFirst.current?.migrations.length ?? 0) > 0, 'the manifest records the migrations the build knows')
          yield* mao('lkg', 'status')

          // 2. A broken bundle never becomes LKG, even with autoFallback on: the gate runs it on a home without a store.
          assert.strictEqual((yield* mao('lkg', 'config', '--auto-fallback', 'on')).exitCode, 0)
          const broken = path.join(tmp, 'broken')
          yield* fs.makeDirectory(broken, { recursive: true })
          yield* fs.writeFileString(path.join(broken, 'mao.mjs'), "throw new Error('deliberately broken build')\n")
          const refused = yield* mao('lkg', 'promote', '--from', broken)
          assert.strictEqual(refused.exitCode, 5, refused.stderr)
          assert.include(refused.stderr, 'refused by the health gate: boots (node)')
          assert.include(refused.stderr, 'deliberately broken build')
          assert.strictEqual((yield* status).current?.id, id1, 'current did not move')
          assert.lengthOf(yield* fs.readDirectory(path.join(home, 'lkg', 'logs')), 1, 'the refused gate left its log')
          assert.lengthOf(yield* fs.readDirectory(path.join(home, 'lkg', 'staging')), 0, 'the candidate was cleaned up')

          // 2b. A build whose short commands work but whose server crashes is refused too (the Bun binary once did this).
          const brokenServe = path.join(tmp, 'broken-serve')
          yield* fs.copy(dist, brokenServe)
          const serveChunk = (yield* fs.readDirectory(path.join(brokenServe, 'chunks'))).find(
            name => name.startsWith('serve-') && !name.startsWith('serve-ui-'),
          )
          assert.isDefined(serveChunk, '`mao serve` loads its own chunk')
          yield* fs.writeFileString(path.join(brokenServe, 'chunks', serveChunk ?? ''), "throw new ReferenceError('deliberately broken serve')\n")
          const serveRefused = yield* mao('lkg', 'promote', '--from', brokenServe)
          assert.strictEqual(serveRefused.exitCode, 5, serveRefused.stderr)
          assert.include(serveRefused.stderr, 'refused by the health gate: serve (node)')
          assert.include(serveRefused.stderr, 'deliberately broken serve')
          assert.strictEqual((yield* status).current?.id, id1, 'current did not move')

          // 3. A second build moves current forward; rollback goes back, and forward again by id prefix.
          const dist2 = path.join(tmp, 'dist2')
          yield* fs.copy(dist, dist2)
          yield* fs.writeFileString(path.join(dist2, 'mao.mjs'), `${yield* fs.readFileString(path.join(dist2, 'mao.mjs'))}\n// second build\n`)
          assert.strictEqual((yield* mao('lkg', 'promote', '--from', dist2)).exitCode, 0)
          const id2 = (yield* status).current?.id ?? ''
          assert.notStrictEqual(id2, id1)
          yield* mao('lkg', 'list')
          assert.strictEqual((yield* mao('lkg', 'rollback')).exitCode, 0)
          assert.strictEqual((yield* status).current?.id, id1)
          assert.strictEqual((yield* mao('lkg', 'rollback', id2.slice(0, 10))).exitCode, 0)
          assert.strictEqual((yield* status).current?.id, id2)

          // 4. The launcher runs the stored copy: the builds it came from are deleted and PATH holds only node and sh.
          const bin = path.join(tmp, 'bin')
          assert.strictEqual((yield* mao('lkg', 'install-shim', '--dir', bin)).exitCode, 0)
          const brokenStart = path.join(tmp, 'broken-start')
          yield* fs.copy(dist2, brokenStart)
          const startChunk = (yield* fs.readDirectory(path.join(brokenStart, 'chunks'))).find(name => name.startsWith('start-'))
          assert.isDefined(startChunk, 'the CLI loads from its own start chunk')
          yield* fs.writeFileString(path.join(brokenStart, 'chunks', startChunk ?? ''), "throw new Error('deliberately broken start')\n")
          // The entry answers `--version` without a chunk, so broken chunks pass `boots`: `ops`, the first check that loads
          // them, refuses the build.
          const startRefused = yield* mao('lkg', 'promote', '--from', brokenStart)
          assert.strictEqual(startRefused.exitCode, 5, startRefused.stderr)
          assert.include(startRefused.stderr, 'refused by the health gate: ops (node)')
          assert.strictEqual((yield* status).current?.id, id2, 'current did not move')
          yield* fs.remove(dist, { recursive: true })
          yield* fs.remove(dist2, { recursive: true })
          const nodeDirectory = path.dirname((yield* exec('node', ['-p', 'process.execPath'], { cwd: elsewhere, env })).stdout.trim())
          const shimEnv = { ...env, PATH: `${nodeDirectory}:/usr/bin:/bin` }
          const shim = (...args: ReadonlyArray<string>) =>
            Effect.tap(exec(path.join(bin, 'mao-lkg'), args, { cwd: elsewhere, env: shimEnv }), ran => log(`mao-lkg ${args.join(' ')}`, ran))
          const version = yield* shim('--version')
          assert.strictEqual(version.exitCode, 0, version.stderr)
          assert.match(version.stdout.trim(), new RegExp(`^mao ${cliVersion} \\(source [0-9a-f]{12}\\)$`, 'u'), 'the LKG build names its own source commit')
          const threads = yield* shim('threads', 'list', '--json')
          assert.strictEqual(threads.exitCode, 0, threads.stderr)
          assert.include(threads.stdout, 'kept across builds', 'the LKG uses the same NOTRECODE_HOME')

          // 5. A crash before dispatch re-runs the LKG with the same arguments when autoFallback is on…
          const fellBack = yield* runBundle(brokenStart, ['ops', '--json'], 'mao (start chunk broken)')
          assert.strictEqual(fellBack.exitCode, 0, fellBack.stderr)
          assert.include(fellBack.stderr, 'deliberately broken start')
          assert.include(fellBack.stderr, `falling back to last known good ${id2}`)
          assert.include(
            (yield* Schema.decodeUnknownEffect(Registry)(fellBack.stdout)).map(operation => operation.id),
            'threads.create',
          )
          // …and only says how to run it when it is off.
          assert.strictEqual((yield* shim('lkg', 'config', '--auto-fallback', 'off')).exitCode, 0)
          const hinted = yield* runBundle(brokenStart, ['ops', '--json'], 'mao (start chunk broken)')
          assert.strictEqual(hinted.exitCode, 1)
          assert.strictEqual(hinted.stdout, '')
          assert.include(hinted.stderr, 'mao-lkg ops --json')

          // 6. Data newer than the LKG: the launcher warns with a way out, rollback refuses, and the gate refuses.
          const database = path.join(home, 'data', 'maocode.sqlite')
          yield* Effect.flatMap(
            Effect.service(SqlClient.SqlClient),
            sql => sql`INSERT INTO _migrations (plugin, id, applied_at) VALUES ('threads', '9999-from-a-newer-build', 0)`,
          ).pipe(Effect.provide(SqlitePlatform.node({ filename: database })))
          const warned = yield* shim('--version')
          assert.strictEqual(warned.exitCode, 0)
          assert.include(warned.stderr, "is older than this installation's data")
          assert.include(warned.stderr, 'threads/9999-from-a-newer-build')
          const tooOld = yield* shim('lkg', 'rollback', id1)
          assert.strictEqual(tooOld.exitCode, 5)
          assert.include(tooOld.stderr, '--force')
          const stale = yield* exec(path.join(bin, 'mao-lkg'), ['lkg', 'status', '--json'], { cwd: elsewhere, env: shimEnv })
          const dist3 = path.join(tmp, 'dist3')
          yield* fs.copy(path.join(home, 'lkg', 'versions', id2, 'dist'), dist3)
          yield* fs.writeFileString(path.join(dist3, 'mao.mjs'), `${yield* fs.readFileString(path.join(dist3, 'mao.mjs'))}\n// third build\n`)
          const olderThanData = yield* shim('lkg', 'promote', '--from', dist3)
          assert.strictEqual(olderThanData.exitCode, 5)
          assert.include(olderThanData.stderr, 'migrations (node) — older than the data: threads/9999-from-a-newer-build')
          assert.strictEqual((yield* Schema.decodeUnknownEffect(Status)(stale.stdout)).current?.id, id2)

          yield* recordOutput({
            name: 'lkg',
            command: 'mao lkg … (one session: promote, refuse, rollback, launcher, autoFallback, data newer than the LKG)',
            text: `\n${yield* Ref.get(transcript)}`
              .replaceAll(/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z/gu, '<stamp>')
              .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<thread>')
              .replaceAll(id1, '0.0.1-<build1>')
              .replaceAll(id2, '0.0.1-<build2>')
              .replaceAll(id2.slice(0, 10), '<build2 prefix>')
              .replaceAll(/(gating |candidate |gate-)[0-9a-f]{12}/gu, '$1<hash>'),
            replace: [
              [tmp, '<tmp>'],
              [nodeDirectory, '<node>'],
            ],
          })
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // One rolldown build, then ~40 Node processes: five gates of up to six checks each (one starts a server), the launcher
    // and the fallbacks.
    120_000,
  )
})
