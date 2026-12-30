import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { processWorkspace as workspace, spawnNotre as notre } from '@notrecode/cli-testing/process'

describe('a leftover plugins.builtin id on a one-shot read', () => {
  // The start warns about the leftover id (plugins/config, packages/runtime stale-builtin test). The CLI logger writes
  // through Effect's Console, so only a real process shows that line on its stderr; an in-process harness cannot.
  it.live(
    'the warning is on stderr and the JSON on stdout still parses',
    () =>
      Effect.gen(function* () {
        const dirs = yield* workspace
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { builtin: { 'gone-plugin': { enabled: true } } } }))
        const env = { NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' }
        const json = yield* notre({ args: ['accounts', 'list', '--json'], env })
        assert.strictEqual(json.exitCode, 0, json.stderr)
        assert.doesNotThrow(() => JSON.parse(json.stdout), 'stdout is JSON and nothing else')
        assert.notInclude(json.stdout, 'gone-plugin', 'the warning is not on stdout')
        assert.include(json.stderr, 'gone-plugin', 'the warning names the id on stderr')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two whole CLI starts on a fresh home: 60 s covers a cold compile cache on a loaded host.
    60_000,
  )
})
