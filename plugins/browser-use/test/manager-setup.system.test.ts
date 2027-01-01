import { assert, describe, it } from '@effect/vitest'
import { openSession, platform } from '@notrecode/web-testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { standIn } from './harness.ts'

const Setup = Schema.Struct({
  steps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.String,
      command: Schema.NullOr(Schema.String),
      run: Schema.optionalKey(Schema.Struct({ manager: Schema.NullOr(Schema.String) })),
    }),
  ),
})

// Model the global launch paths recorded in r7wq2mz8. The managers answer discovery only.
// No installation command runs, and the Browse fixture supplies the extension's connection state.
describe('Browse setup from a global package manager', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const [manager, version, query] of [
      ['pnpm', '12.31.0', 'bin -g'],
      ['bun', '1.5.0', 'pm bin -g'],
    ] as const) {
      it.effect(
        `finds Browse in the ${manager} bin and waits for pairing before completing setup`,
        () =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const root = yield* fs.makeTempDirectoryScoped({ prefix: 'browse-setup-' })
            const bin = path.join(root, manager, 'bin')
            const tools = path.join(root, 'tools')
            yield* fs.makeDirectory(bin, { recursive: true })
            yield* fs.makeDirectory(tools)
            // Shadow host programs, including an already installed Browse. The scratch global bin wins once populated.
            for (const name of ['npm', 'pnpm', 'bun', 'browse']) {
              const file = path.join(tools, name)
              const answers = name === manager ? `--version) echo ${version} ;;\n'${query}') echo '${bin}' ;;` : ''
              yield* fs.writeFileString(file, `#!/bin/sh\ncase "$*" in\n${answers}\n*) exit 127 ;;\nesac\n`)
              yield* fs.chmod(file, 0o755)
            }
            const { invoke } = yield* openSession('[]', {
              server: 'own',
              env: {
                NOTRECODE_WEB_ENABLE: 'browser-use',
                NOTRECODE_WEB_OWNER: '1',
                PATH: `${bin}:${tools}:${globalThis.process.env.PATH ?? ''}`,
              },
            })
            const read = Effect.gen(function* () {
              const report = yield* Schema.decodeUnknownEffect(Setup)(yield* invoke('onboarding.status', { plugin: 'browser-use' }))

              return {
                browse: report.steps.find(step => step.id === 'browse'),
                extension: report.steps.find(step => step.id === 'extension'),
              }
            })
            const before = yield* read
            const command = `${manager} add -g @opencode/browse@0.5.2`
            assert.strictEqual(before.browse?.status, 'todo')
            assert.strictEqual(before.browse?.run?.manager, manager)
            assert.strictEqual(before.browse?.command, command)

            const browse = yield* standIn({ connected: false })
            yield* fs.symlink(browse.command, path.join(bin, 'browse'))
            const installed = yield* read
            assert.strictEqual(installed.browse?.status, 'done')
            assert.strictEqual(installed.browse?.command, command)
            assert.strictEqual(installed.extension?.status, 'todo')
            assert.strictEqual(installed.extension?.command, 'browse install --agent none')

            yield* browse.now({ connected: true })
            const paired = yield* read
            assert.strictEqual(paired.browse?.status, 'done')
            assert.strictEqual(paired.extension?.status, 'done')
          }),
        // Each manager needs a fresh scratch server with its own PATH.
        60_000,
      )
    }
  })
})
