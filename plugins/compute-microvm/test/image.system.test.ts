import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Shell } from '@maocode/compute/shell'
import { makeKernel } from '@maocode/kernel'
import { renderOutput } from '@maocode/runtime-contracts/render'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import { ImageScripts } from '../src/image.ts'
import { microvmComputePlugin, microvmExposures, microvmImageBuild } from '../src/index.ts'

/**
 * `compute.microvm.image.build` on this machine (a `local` host) with the real mke2fs: `NOTRECODE_MKE2FS_PATH`, else
 * /sbin or /usr/sbin; skipped with a log line when there is none (macOS: `nix build nixpkgs#e2fsprogs.bin`). busybox and
 * Node are small stand-in files: the builder copies them, it does not run them.
 */
const settings = Config.String('NOTRECODE_MKE2FS_PATH').pipe(Config.withDefault(''))

const sh = (script: string, what: string) =>
  Shell.run({ command: '/bin/sh', args: ['-c', script], timeoutMs: 60_000, what, hint: 'see stderr' }).pipe(
    Effect.flatMap(outcome => Shell.requireSuccess(outcome, what, 'see stderr')),
  )

describe('compute.microvm.image.build', () => {
  it.live(
    'builds a rootfs with the worker, the guest init and the recipe files, finds it again by content hash, and rebuilds it byte for byte',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const configured = yield* settings
        const candidates = [configured, '/sbin/mke2fs', '/usr/sbin/mke2fs'].filter(candidate => candidate !== '')
        const mke2fs = (yield* Effect.filter(candidates, candidate => fs.exists(candidate)))[0]
        if (mke2fs === undefined) {
          yield* Effect.logInfo('image-build skipped: no mke2fs (set NOTRECODE_MKE2FS_PATH)')
          return
        }
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-image-' })
        const busybox = path.join(dir, 'busybox')
        const node = path.join(dir, 'node')
        yield* fs.writeFileString(busybox, '#!/bin/sh\necho busybox stand-in\n')
        yield* fs.writeFileString(node, '#!/bin/sh\necho node stand-in\n')
        yield* fs.chmod(busybox, 0o755)
        yield* fs.chmod(node, 0o755)
        const kernel = yield* makeKernel([microvmComputePlugin({ hosts: [{ name: 'here', transport: 'local', homeRoot: path.join(dir, 'home'), mke2fs }] })])
        const recipe = { sizeMb: 64, busybox, node, files: [{ path: '/etc/maocode/hello.conf', content: 'region=eu\n' }] }

        const first = yield* kernel.invoke(microvmImageBuild, { recipe })
        assert.deepStrictEqual([first.host, first.cached, first.sizeMb], ['here', false, 64])
        assert.match(first.hash, /^[0-9a-f]{64}$/)
        assert.strictEqual(first.path, path.join(dir, 'home', 'images', `${first.hash}.ext4`))
        const again = yield* kernel.invoke(microvmImageBuild, { recipe })
        assert.deepStrictEqual([again.cached, again.path, again.hash, again.imageSha256], [true, first.path, first.hash, first.imageSha256])
        const rebuilt = yield* kernel.invoke(microvmImageBuild, { recipe, rebuild: true })
        assert.deepStrictEqual([rebuilt.cached, rebuilt.imageSha256], [false, first.imageSha256])
        // Any input change is a new image.
        const other = yield* kernel.invoke(microvmImageBuild, { recipe: { ...recipe, files: [{ path: '/etc/maocode/hello.conf', content: 'region=us\n' }] } })
        assert.notStrictEqual(other.hash, first.hash)
        // Nothing but the images is left in the cache directory.
        assert.deepStrictEqual((yield* fs.readDirectory(path.join(dir, 'home', 'images'))).sort(), [`${first.hash}.ext4`, `${other.hash}.ext4`].sort())

        const debugfs = path.join(path.dirname(mke2fs), 'debugfs')
        if (yield* fs.exists(debugfs)) {
          const cat = (file: string) =>
            Effect.map(
              sh(`${Shell.quote(debugfs)} -R ${Shell.quote(`cat ${file}`)} ${Shell.quote(first.path)} 2>/dev/null`, `read ${file}`),
              outcome => outcome.stdout,
            )
          const init = yield* fs.readFileString(path.resolve(import.meta.dirname, '..', 'guest', 'maocode-guest-init.sh'))
          assert.strictEqual(yield* cat('/sbin/init'), init)
          assert.strictEqual(yield* cat('/usr/local/bin/mao'), ImageScripts.maoWrapper)
          assert.strictEqual(yield* cat('/etc/maocode/hello.conf'), 'region=eu\n')
          assert.strictEqual(yield* cat('/opt/maocode/node'), '#!/bin/sh\necho node stand-in\n')
          assert.include(yield* cat('/opt/maocode/worker.mjs'), 'worker')
        }

        const enabled = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_SCREENSHOTS')).pipe(Effect.orElseSucceed(() => Option.none())))
        if (enabled === '1') {
          const render = microvmExposures.flatMap(exposure =>
            exposure._tag === 'Tool' && exposure.operation === microvmImageBuild.id && exposure.render !== undefined ? [exposure.render] : [],
          )[0]
          const print = (output: typeof first, input: typeof microvmImageBuild.input.Type) =>
            render === undefined ? '' : (renderOutput({ spec: render, output, input })?.lines ?? []).map(line => line.text).join('\n')
          const redact = (text: string) => text.replaceAll(dir, '/tmp/maocode-image')
          yield* fs.writeFileString(
            path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'cli', 'artifacts', 'compute-microvm-image.txt'),
            redact(
              `$ mao compute microvm image build --recipe '{"sizeMb":64,…}'\n${print(first, { recipe })}\n\n$ mao compute microvm image build --recipe '{"sizeMb":64,…}'\n${print(again, { recipe })}\n`,
            ),
          )
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // 120 s: bundling the fleet worker with rolldown (once) and three mke2fs runs; 7.7 s build, 2.7 s cached lookup
    // measured at load 27.
    120_000,
  )
})
