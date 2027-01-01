import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Config, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { microvmImageBuild } from '../src/contracts.ts'

/**
 * IBC3. Point NOTRECODE_IMAGE_CLI_DIST at the directory produced by node apps/cli/build.ts --no-binaries.
 * Only the distribution travels to the scratch installation. In particular, never copy guest/ from the checkout.
 * The local image builder needs e2fsprogs but no VM, mount, privilege or network.
 */
const distribution = Config.String('NOTRECODE_IMAGE_CLI_DIST').pipe(Config.withDefault(''))
const imageResult = Schema.decodeUnknownSync(Schema.fromJsonString(microvmImageBuild.output))

describe('the installed microVM image builder', () => {
  it.live(
    'packs the shipped init and a prebuilt worker, reuses the image, rebuilds identical bytes and diagnoses a missing bundle',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const source = yield* distribution
        if (source === '') {
          yield* Effect.logInfo('Installed image case skipped. Set NOTRECODE_IMAGE_CLI_DIST to the built CLI directory containing notre.mjs.')
          return
        }
        const configured = yield* Config.String('NOTRECODE_MKE2FS_PATH').pipe(Config.withDefault(''))
        const candidates = configured === '' ? ['/sbin/mke2fs', '/usr/sbin/mke2fs'] : [configured]
        const mke2fs = (yield* Effect.filter(candidates, file => fs.exists(file)))[0]
        if (mke2fs === undefined) return assert.fail('Set NOTRECODE_MKE2FS_PATH to mke2fs beside debugfs from e2fsprogs.')
        const debugfs = path.join(path.dirname(mke2fs), 'debugfs')
        assert.isTrue(yield* fs.exists(debugfs), 'Install debugfs beside mke2fs to inspect the image without mounting it.')

        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-installed-image-' })
        const dist = path.join(scratch, 'dist')
        const home = path.join(scratch, 'home')
        const work = path.join(scratch, 'work')
        const homeRoot = path.join(scratch, 'host')
        yield* fs.copy(source, dist)
        yield* fs.makeDirectory(home)
        yield* fs.makeDirectory(work)
        const run = (command: string, args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make(command, args, {
                cwd: work,
                stdin: 'ignore',
                extendEnv: false,
                env: {
                  HOME: home,
                  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
                  NOTRECODE_HOME: home,
                  NOTRECODE_SHARED_SERVER: 'off',
                  NOTRECODE_OPEN: '0',
                },
              }),
            )
            const [stdout, stderr, code] = yield* Effect.all(
              [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
              { concurrency: 'unbounded' },
            )

            return { stdout, stderr, code: Number(code) }
          }).pipe(Effect.scoped)

        // These files are image inputs only. Nothing in the guest is executed.
        const busybox = path.join(work, 'busybox')
        const node = path.join(work, 'node')
        for (const file of [busybox, node]) {
          yield* fs.writeFileString(file, '#!/bin/sh\nexit 1\n')
          yield* fs.chmod(file, 0o755)
        }
        const worker = path.join(work, 'worker.mjs')
        const content = 'export const fixture = "installed image worker"\n'
        yield* fs.writeFileString(worker, content)
        const configure = (workerBundle: string) => {
          const config = { hosts: [{ name: 'here', transport: 'local', homeRoot, mke2fs }], workerBundle }
          const builtin = { compute: { enabled: true }, 'compute-microvm': { enabled: true, config } }
          return fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ plugins: { builtin } }))
        }
        const recipe = JSON.stringify({ sizeMb: 64, busybox, node })
        const invoke = (extra: ReadonlyArray<string>) =>
          run(process.execPath, [path.join(dist, 'notre.mjs'), 'compute', 'microvm', 'image', 'build', '--recipe', recipe, '--json', ...extra])
        const build = (extra: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* invoke(extra)
            assert.strictEqual(result.code, 0, result.stderr + result.stdout)

            return imageResult(result.stdout)
          })

        yield* configure(worker)
        const first = yield* build([])
        assert.isFalse(first.cached)
        assert.strictEqual(first.path, path.join(homeRoot, 'images', `${first.hash}.ext4`))
        assert.match(first.imageSha256, /^[a-f0-9]{64}$/)
        const cat = (file: string) =>
          Effect.gen(function* () {
            const result = yield* run(debugfs, ['-R', `cat ${file}`, first.path])
            assert.strictEqual(result.code, 0, result.stderr)

            return result.stdout
          })
        const expectedInit = yield* fs.readFileString(path.resolve(import.meta.dirname, '../guest/notrecode-guest-init.sh'))
        assert.strictEqual(yield* cat('/sbin/init'), expectedInit)
        assert.strictEqual(yield* cat('/opt/notrecode/worker.mjs'), content)
        assert.deepStrictEqual(yield* build([]), { ...first, cached: true })
        assert.deepStrictEqual(yield* build(['--rebuild']), first)

        const missing = path.join(work, 'missing-worker.mjs')
        yield* configure(missing)
        const failure = yield* invoke([])
        assert.notStrictEqual(failure.code, 0)
        const diagnostic = failure.stderr + failure.stdout
        assert.include(diagnostic, missing)
        assert.include(diagnostic, 'compute-microvm.workerBundle')
        assert.notInclude(diagnostic, 'cannot read the bundled guest init')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Four isolated CLI boots, two 64 MiB ext4 builds and two debugfs reads on a shared host.
    120_000,
  )
})
