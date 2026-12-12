import { assert, describe, it } from '@effect/vitest'
import { denyNetworkWrapper } from '@maocode/host'
import { Effect, FileSystem, Option, Path } from 'effect'
import { writePluginApiShims } from '../src/index.ts'
import { emptyGrant, isolatedWorkspace, prefixRuns } from './isolation.ts'
import { platform } from './workspace.ts'

/**
 * An installation home reached through another spelling of its path: macOS `/tmp` -> `/private/tmp`, `/var` ->
 * `/private/var`, or any symlinked home. Node's permission model checks the *real* path it resolved, so the child's
 * `--allow-fs-read` roots must be resolved too. The plugin API shims sit under that home; an unresolved root denies them
 * while the plugin's own content directory (already resolved) is allowed, and the plugin cannot import `@maocode/kernel`.
 *
 * That is the documented example plugin (`docs/guide/hello-plugin`) installed with no grant, from a home under /tmp.
 */
const api = [
  { specifier: '@maocode/kernel', load: () => import('@maocode/kernel') },
  { specifier: 'effect', load: () => import('effect') },
] as const

describe('an isolated plugin in a home reached through a symlink', () => {
  it.live(
    'loads and serves its operations, because the child is granted the real path of its shims',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Outside the repository: the shims are then the only way the plugin imports the kernel, as on a real install.
        const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'iso-linked-' }))
        const link = path.join(scratch, 'home-link')
        const children = api.map(module => ({ specifier: module.specifier, url: import.meta.resolve(module.specifier) }))
        const workspace = yield* isolatedWorkspace({
          id: 'iso',
          grant: { ...emptyGrant },
          directory: path.join(scratch, 'home'),
          reachableThrough: link,
          // Only the two modules this home's shims answer: everything else a checkout's node_modules would resolve.
          source: ({ id }) => `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'

const ping = defineOperation({
  id: '${id}.ping',
  kind: 'query',
  description: 'Answers when the child is up.',
  input: Schema.Struct({}),
  output: Schema.String,
})

export default definePlugin({
  id: '${id}',
  version: '1.0.0',
  operations: [ping],
  setup: Effect.succeed([contribute(ping).impl({ name: 'iso', run: () => Effect.succeed('symlink ok') })]),
})
`,
          prepareSource: directory => Effect.map(writePluginApiShims({ directory, modules: api }), () => children),
        })
        const outcome = yield* workspace.host.reload
        // This plugin asks for no `net`, so the host must take the network away from its child. Where it cannot — no
        // wrapper on this machine, `unshare` on a host that forbids unprivileged user namespaces, or the test switch
        // stating that host — the child is refused before its shims are reached, and that refusal is the assertion.
        const wrapper = yield* denyNetworkWrapper(globalThis.process.platform)
        const sandboxRuns = Option.isSome(wrapper) && (yield* prefixRuns(wrapper.value))
        if (globalThis.process.env['NOTRECODE_TEST_NETWORK_SANDBOX'] === 'refused' || !sandboxRuns) {
          assert.strictEqual(outcome._tag, 'Kept', `a host that cannot take the network away refuses the child: ${JSON.stringify(outcome)}`)
          if (outcome._tag !== 'Kept') return
          assert.include(outcome.reason, 'it is not granted network access and this host cannot take it away')
          return
        }
        assert.strictEqual(outcome._tag, 'Reloaded', `the isolated plugin loads from a symlinked home: ${JSON.stringify(outcome)}`)
        assert.strictEqual(yield* workspace.kernel.invokeEncoded('iso.ping', {}), 'symlink ok')
      }).pipe(Effect.provide(platform)),
    // One real child process (`node --permission`) importing the kernel from the installation.
    30_000,
  )
})
