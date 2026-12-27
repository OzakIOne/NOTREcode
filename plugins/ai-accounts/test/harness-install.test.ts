import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { harnessInstall, harnessInstallPlan, type HarnessInstallPlan } from '../src/harness-install-contract.ts'
import { accountsKernel, sentinel, withEnv } from './harness.ts'

/**
 * A scratch root for fixture executables, removed with the test scope. It is the whole PATH: a host directory such as
 * `/usr/bin` holds whatever that machine installed (CircleCI's image ships `pipx` there), so neither a developer's nor a
 * CI image's own `claude`, `uv` or `pipx` decides these assertions. Fixture scripts call `/bin/cat` and `/bin/chmod` by
 * absolute path instead.
 */
const fixtureRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-install-' })
  const bin = path.join(root, 'bin')
  yield* fs.makeDirectory(bin, { recursive: true })

  const file = (name: string, body: string, mode = 0o755) =>
    fs.writeFileString(path.join(bin, name), body).pipe(Effect.andThen(fs.chmod(path.join(bin, name), mode)))
  return { root, bin, file, searchPath: bin }
}).pipe(Effect.provide(NodeServices.layer))

/** An official installer, faked at the boundary: it never downloads anything, and it writes what a real one would. */
const installer = (options: { readonly witness: string; readonly installs?: string }) =>
  [
    '#!/bin/sh',
    // Any credential or provider profile this installation holds in its environment fails the run: an installer is a
    // vendored download, and it never needs the person's tokens to install a CLI.
    '[ -z "$ANTHROPIC_API_KEY" ] && [ -z "$CLAUDE_CONFIG_DIR" ] || exit 8',
    `printf x >> '${options.witness}'`,
    ...(options.installs === undefined
      ? []
      : [`/bin/cat > '${options.installs}' <<'CLI'`, '#!/bin/sh', "printf '2.1.314 (Claude Code)\\n'", 'CLI', `/bin/chmod 755 '${options.installs}'`]),
    'exit 0',
    '',
  ].join('\n')

const planOf = (options: { readonly searchPath: string; readonly runtime: 'vibe' | 'claude'; readonly home: string }) =>
  Effect.gen(function* () {
    const { kernel } = yield* accountsKernel({ onlyNamedCli: true })
    return yield* kernel
      .invoke(harnessInstallPlan, { runtime: options.runtime })
      .pipe(withEnv({ PATH: options.searchPath, HOME: options.home, TMPDIR: options.home }))
  })

const targetOf = (plan: HarnessInstallPlan) => {
  const [first] = plan.targets
  assert.isDefined(first, 'a plan names the one runtime it was asked for')
  return first
}

describe('harness install', () => {
  it.live('plans the official installer of a missing CLI, and names a piped script only where the vendor documents one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { file, searchPath, root } = yield* fixtureRoot
        // Vibe on a machine with no package manager: the vendor's own documented one-liner, flagged as a piped script.
        const scripted = yield* planOf({ searchPath, runtime: 'vibe', home: root })
        const vibe = targetOf(scripted)
        assert.strictEqual(vibe.state, 'missing')
        assert.strictEqual(vibe.command?.manager, 'script')
        assert.isTrue(vibe.command?.pipesScript)
        assert.deepEqual(vibe.command?.argv.slice(0, 2), ['/bin/sh', '-c'])
        assert.include(vibe.command?.argv[2] ?? '', 'curl -LsSf https://mistral.ai/vibe/install.sh | bash')
        assert.include(vibe.command?.documentedAt ?? '', 'mistral-vibe')
        // The same CLI where `uv` exists: exact argv, no shell, so nothing is piped into one.
        yield* file('uv', '#!/bin/sh\nexit 0\n')
        const managed = targetOf(yield* planOf({ searchPath, runtime: 'vibe', home: root }))
        assert.strictEqual(managed.state, 'missing')
        assert.strictEqual(managed.command?.manager, 'uv')
        assert.isFalse(managed.command?.pipesScript ?? true)
        assert.deepEqual(managed.command?.argv, [`${root}/bin/uv`, 'tool', 'install', 'mistral-vibe'])
        // Signing in is the CLI's own step: the plan hands off to it and never asks for a token.
        assert.deepEqual(managed.signIn.argv, ['vibe'])
        assert.include(managed.signIn.note, 'never reads')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('installs a missing CLI after one approval, then proves it answers', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { file, searchPath, root, bin } = yield* fixtureRoot
        const witness = `${root}/runs`
        yield* file('npm', installer({ witness, installs: `${bin}/claude` }))
        const planned = yield* planOf({ searchPath, runtime: 'claude', home: root })
        const claude = targetOf(planned)
        assert.strictEqual(claude.state, 'missing')
        assert.strictEqual(claude.command?.manager, 'npm')
        assert.isFalse(claude.command?.pipesScript ?? true)
        assert.deepEqual(claude.command?.argv, [`${bin}/npm`, 'install', '--global', '@anthropic-ai/claude-code'])

        const { kernel } = yield* accountsKernel({ onlyNamedCli: true })
        const report = yield* kernel.invoke(harnessInstall, { runtime: 'claude', planId: planned.planId, confirm: true }).pipe(
          // The credential this installation holds is never in the installer's environment, and never echoed back.
          withEnv({ PATH: searchPath, HOME: root, TMPDIR: root, ANTHROPIC_API_KEY: sentinel, CLAUDE_CONFIG_DIR: '/nope' }),
        )
        assert.strictEqual(report.outcome.state, 'installed')
        assert.strictEqual(report.outcome.resolvedPath, `${bin}/claude`)
        assert.strictEqual(report.outcome.exitCode, 0)
        assert.notInclude(`${report.outcome.message} ${report.outcome.hint}`, sentinel)
        assert.deepEqual(report.outcome.signIn.argv, ['claude'])
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString(witness), 'x')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('refuses a plan whose machine changed, and runs nothing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { file, searchPath, root, bin } = yield* fixtureRoot
        const witness = `${root}/runs`
        yield* file('npm', installer({ witness, installs: `${bin}/claude` }))
        // The plan is printed while the CLI is missing, then something else installs it: the approved command is no
        // longer the one this machine would run, so the approval does not cover it.
        const planned = yield* planOf({ searchPath, runtime: 'claude', home: root })
        yield* file('claude', "#!/bin/sh\nprintf '2.1.314 (Claude Code)\\n'\n")
        const { kernel } = yield* accountsKernel({ onlyNamedCli: true })
        const refused = yield* Effect.flip(
          kernel
            .invoke(harnessInstall, { runtime: 'claude', planId: planned.planId, confirm: true })
            .pipe(withEnv({ PATH: searchPath, HOME: root, TMPDIR: root })),
        )
        assert.strictEqual(refused._tag, 'HarnessInstallPlanStale')
        const fs = yield* FileSystem.FileSystem
        assert.isFalse(yield* fs.exists(witness))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reports a CLI that is already there instead of reinstalling it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { file, searchPath, root, bin } = yield* fixtureRoot
        const witness = `${root}/runs`
        yield* file('npm', installer({ witness }))
        yield* file('claude', "#!/bin/sh\nprintf '2.1.314 (Claude Code)\\n'\n")
        const planned = yield* planOf({ searchPath, runtime: 'claude', home: root })
        assert.strictEqual(targetOf(planned).state, 'installed')
        assert.isNull(targetOf(planned).command)
        const { kernel } = yield* accountsKernel({ onlyNamedCli: true })
        const report = yield* kernel
          .invoke(harnessInstall, { runtime: 'claude', planId: planned.planId, confirm: true })
          .pipe(withEnv({ PATH: searchPath, HOME: root, TMPDIR: root }))
        assert.strictEqual(report.outcome.state, 'already-installed')
        assert.strictEqual(report.outcome.resolvedPath, `${bin}/claude`)
        const fs = yield* FileSystem.FileSystem
        assert.isFalse(yield* fs.exists(witness))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
