import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { harnessUpdatePlan } from '../src/version-update-contract.ts'
import { accountsKernel, withEnv } from './harness.ts'

/**
 * `notre harness plan --providers claude` must read the one CLI it is about: the plan narrowed its rows after the
 * inventory had already probed every harness on PATH, so asking for one row cost seven `--version` spawns (qs-release
 * measured `copilot --version` alone at 1.7 s). The plan now hands its providers to the inventory read, and this proves
 * it with the probe counter the versions tests use.
 */
const script = (body: string) => `#!/bin/sh\n${body}\nexit 0\n`

describe('harness update plan', () => {
  it.live('a plan for one provider reads one CLI, and the plan for all reads the rest', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-plan-' })
        const bin = path.join(root, 'bin')
        yield* fs.makeDirectory(bin, { recursive: true })
        const counter = path.join(root, 'count')
        const record = `printf x >> '${counter}'`
        yield* fs.writeFileString(path.join(bin, 'claude'), script(`${record}\nprintf '2.1.314 (Claude Code)\\n'`))
        yield* fs.chmod(path.join(bin, 'claude'), 0o755)
        yield* fs.writeFileString(path.join(bin, 'codex'), script(`${record}\nprintf 'codex-cli 0.159.2\\n'`))
        yield* fs.chmod(path.join(bin, 'codex'), 0o755)
        yield* fs.writeFileString(path.join(bin, 'opencode'), script(`${record}\nprintf '0.9.1\\n'`))
        yield* fs.chmod(path.join(bin, 'opencode'), 0o755)
        const env = { HOME: root, PATH: bin, TMPDIR: root }
        const kernel = yield* accountsKernel({ onlyNamedCli: true }).pipe(Effect.map(accounts => accounts.kernel))

        const one = yield* kernel.invoke(harnessUpdatePlan, { providers: ['claude'] }).pipe(withEnv(env))
        assert.deepStrictEqual(
          one.targets.map(target => target.provider),
          ['claude'],
          'the plan answers the provider it was asked about',
        )
        assert.strictEqual(yield* fs.readFileString(counter), 'x', 'one provider means one probe, not one per CLI on PATH')

        const all = yield* kernel.invoke(harnessUpdatePlan, {}).pipe(withEnv(env))
        assert.includeMembers(
          all.targets.map(target => target.provider),
          ['claude', 'codex', 'opencode'],
          'the plan without providers still covers every CLI',
        )
        // The probe result is cached per executable fingerprint (`ai_harness_probes`): the CLIs the first plan never
        // read are read once here, and the one it did read is answered from the cache.
        assert.strictEqual(yield* fs.readFileString(counter), 'xxx', 'only the two CLIs the first plan never read are probed')
        yield* kernel.invoke(harnessUpdatePlan, {}).pipe(withEnv(env))
        assert.strictEqual(yield* fs.readFileString(counter), 'xxx', 'a repeated plan spawns nothing')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
