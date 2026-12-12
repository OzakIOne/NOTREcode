import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { local } from '@maocode/runtime'
import { pluginsDisable, pluginsEnable } from '@maocode/runtime/plugin-switch-contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path } from 'effect'
import { webBuiltins } from '../src/server/profile.ts'

/** What the threads list, Settings and Discover read: each must answer whatever single built-in was just switched on. */
const surfaces = ['threads.list', 'config.schema', 'secrets.list', 'plugins.catalog', 'ui.contributions', 'plugins.list'] as const

/**
 * A `secret` CLI that says it is unlocked but then sits on an unlock prompt for every read, like the owner's over a locked
 * Bitwarden (2026-12-06): the machine condition under which secret-vaults took every other plugin down. It goes first on
 * `PATH` for this file's worker only, and comes off again when the scope closes.
 */
const promptingVaultOnPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-prompting-vault-' })
  const script = `#!/bin/sh\ncase "$1" in --version) echo 'secret 2.7.0' ;; status) echo 'unlocked - ready.' ;; *) exec /bin/sleep 30 ;; esac\n`
  yield* fs.writeFileString(path.join(bin, 'secret'), script, { mode: 0o755 })
  const hostPath = process.env.PATH ?? ''
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.env.PATH = `${bin}:${hostPath}`
    }),
    () =>
      Effect.sync(() => {
        process.env.PATH = hostPath
      }),
  )
})

/** The surfaces of `among` that failed or stalled, each with why. */
const brokenSurfaces = (among: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const results = yield* Effect.forEach(
      among,
      id =>
        kernel.invokeEncoded(id, {}).pipe(
          Effect.timeoutOption('8 seconds'),
          Effect.map(answer => (Option.isNone(answer) ? Option.some(`${id} did not answer within 8 s`) : Option.none<string>())),
          Effect.catchTag('ResolutionError', () => Effect.succeed(Option.some(`${id} is not served`))),
          Effect.catchCause(cause => Effect.succeed(Option.some(`${id} failed: ${String(cause)}`))),
        ),
      { concurrency: 'unbounded' },
    )
    return results.flatMap(result => (Option.isSome(result) ? [result.value] : []))
  })

describe('every built-in, switched on alone, leaves the others serving', () => {
  it.live(
    'threads, Settings and Discover still load after each off-by-default built-in is turned on, then off again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-one-at-a-time-' })
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        yield* fs.makeDirectory(project, { recursive: true })
        yield* promptingVaultOnPath
        // One `secret:` reference in the config, its value in the plain file store: what Settings › Secrets resolves.
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({
            server: { tokens: [{ token: 'secret:SCRATCH_TOKEN', participant: { id: 'scratch', kind: 'human' } }] },
            plugins: { builtin: { 'secret-stores': { config: { writeTo: 'file' } } } },
          }),
        )
        const builtins = webBuiltins({ scriptedTurns: undefined, project, coreTools: false })
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invokeEncoded('secrets.set', { alias: 'SCRATCH_TOKEN', value: 'scratch-token-value' })
          // Whatever a fresh home serves of them is what every single built-in must leave serving.
          const missing = yield* brokenSurfaces(surfaces)
          const served = surfaces.filter(id => !missing.some(line => line.startsWith(`${id} `)))
          assert.includeMembers(served, ['threads.list', 'plugins.list', 'plugins.catalog', 'ui.contributions'])
          const broken: Array<string> = []
          const candidates = builtins.filter(entry => !entry.enabledByDefault && entry.manifest?.core !== true)
          assert.isAbove(candidates.length, 10)
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one built-in at a time is the claim
          for (const entry of candidates) {
            // A refusal (a missing requirement, a setup step) is the guided path, not a break: only the others matter.
            const enabled = yield* kernel.invoke(pluginsEnable, { id: entry.id }).pipe(Effect.result)
            const found = yield* brokenSurfaces(served)
            broken.push(...found.map(line => `${entry.id}: ${line}`))
            if (enabled._tag === 'Success') yield* kernel.invoke(pluginsDisable, { id: entry.id }).pipe(Effect.ignore)
          }
          assert.deepStrictEqual(broken, [])
        }).pipe(
          Effect.scoped,
          Effect.provide(
            local({ project, pluginLoad: 'off', builtins }).pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, HOME: path.join(root, 'user'), PATH: process.env.PATH ?? '' } })),
                ),
              ),
            ),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About a hundred built-ins, each one a generation on and one off, with every surface read in between.
    900_000,
  )
})
