import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Config, Effect } from 'effect'
import { microvmComputePlugin, microvmImageBuild } from '../src/index.ts'

/**
 * `compute.microvm.image.build` on a real host over ssh, building the rootfs the periodic check
 * `compute/microvm-lifecycle` (verification/src/checks/microvm.ts, ledger CP6 + CP7) then boots in Firecracker. The check
 * prepares `NOTRECODE_VERIFY_FC_DIR`, sets these variables and removes everything afterwards; `pnpm test` never runs it.
 * Prints `fc-image path=… hash=… sha=… cached=…` for the check.
 */
const settings = Config.all({
  enabled: Config.String('NOTRECODE_VERIFY_FC_IMAGE').pipe(Config.withDefault('')),
  ssh: Config.String('NOTRECODE_SSH_PATH').pipe(Config.withDefault('/usr/bin/ssh')),
  target: Config.String('NOTRECODE_VERIFY_FC_TARGET').pipe(Config.withDefault('')),
  /** The prepared directory on the host (absolute); images go under `<dir>/build/images`. */
  dir: Config.String('NOTRECODE_VERIFY_FC_DIR').pipe(Config.withDefault('')),
  /** Node on the host: copied into the image to run the worker. */
  node: Config.String('NOTRECODE_VERIFY_FC_NODE').pipe(Config.withDefault('')),
})

describe('compute.microvm.image.build on a real host', () => {
  it.live(
    'builds the Firecracker rootfs on the host over ssh and finds it again by content hash',
    () =>
      Effect.gen(function* () {
        const env = yield* settings
        if (env.enabled !== '1') return
        const homeRoot = `${env.dir}/build`
        const kernel = yield* makeKernel([
          microvmComputePlugin({ sshPath: env.ssh, connectTimeoutSeconds: 10, hosts: [{ name: 'real', target: env.target, homeRoot }] }),
        ])
        const recipe = { node: env.node }
        const built = yield* kernel.invoke(microvmImageBuild, { recipe })
        assert.deepStrictEqual([built.host, built.cached, built.sizeMb], ['real', false, 512])
        assert.strictEqual(built.path, `${homeRoot}/images/${built.hash}.ext4`)
        assert.match(built.imageSha256, /^[0-9a-f]{64}$/)
        const again = yield* kernel.invoke(microvmImageBuild, { recipe })
        assert.deepStrictEqual([again.cached, again.path, again.imageSha256], [true, built.path, built.imageSha256])
        yield* Effect.log(`fc-image path=${built.path} hash=${built.hash.slice(0, 16)} sha=${built.imageSha256.slice(0, 16)} cached-again=${again.cached}`)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // 360 s: bundling the fleet worker with rolldown, copying busybox, Node and its libraries and writing a 512 MB ext4
    // image on a Raspberry Pi's SD card over ssh.
    360_000,
  )
})
