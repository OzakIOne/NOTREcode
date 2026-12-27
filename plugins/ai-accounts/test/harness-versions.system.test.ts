import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { harnessVersionTargets } from '@notrecode/agent-runtime-contracts/version-targets'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, FileSystem, Path } from 'effect'
import type { AiAccountsOptions } from '../src/options.ts'
import { harnessVersions, type VersionRow } from '../src/version-contract.ts'
import { accountsKernel, sentinel, withEnv } from './harness.ts'

/** A fixture CLI: runs only `--version` (prefix args allowed), then prints `body` and exits `exitCode`. */
const script = (options: { readonly pre?: string; readonly body: string; readonly exitCode?: number }) =>
  `#!/bin/sh\n${options.pre ?? ''}\n${options.body}\nexit ${options.exitCode ?? 0}\n`

/**
 * A scratch root for fixture CLIs, removed with the test scope. `directory` only joins a PATH entry; `mkdir` creates it;
 * `file` writes one executable fixture.
 */
const fixtureRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-versions-' })

  const directory = (name: string) => path.join(root, name.replaceAll('/', '-'))
  const mkdir = (at: string) => fs.makeDirectory(at, { recursive: true })
  const file = (at: string, body: string, mode = 0o755) => fs.writeFileString(at, body).pipe(Effect.andThen(fs.chmod(at, mode)))
  return { root, path, directory, mkdir, file }
}).pipe(Effect.provide(NodeServices.layer))

const inventory = (options: { readonly path: string; readonly accounts?: AiAccountsOptions }) =>
  Effect.gen(function* () {
    const { kernel } = yield* accountsKernel({ onlyNamedCli: true, accounts: { ...options.accounts } })
    return yield* kernel.invoke(harnessVersions, {}).pipe(withEnv({ HOME: options.path, PATH: options.path, TMPDIR: options.path }))
  })

const row = (rows: ReadonlyArray<VersionRow>, provider: string) => rows.find(each => each.provider === provider)

describe('harness versions', () => {
  it.live('a second read of unchanged executables spawns nothing, and an installer that swaps the file is read again', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path, root } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        const counter = path.join(root, 'count')
        // The counter lives outside the PATH entry, so a probe named `count` can never find it as an executable.
        const record = `printf x >> '${path.join(root, 'count')}'`
        yield* file(path.join(first, 'claude'), script({ pre: record, body: "printf '2.1.314 (Claude Code)\n'" }))
        yield* file(path.join(first, 'codex'), script({ pre: record, body: "printf 'codex-cli 0.159.2\n'" }))
        const env = { HOME: first, PATH: first, TMPDIR: first }
        const kernel = yield* accountsKernel({ onlyNamedCli: true }).pipe(Effect.map(accounts => accounts.kernel))
        const read = kernel.invoke(harnessVersions, {}).pipe(withEnv(env))
        const fs = yield* FileSystem.FileSystem
        const first1 = yield* read
        assert.strictEqual(yield* fs.readFileString(counter), 'xx')
        // The panel re-reads on every open and the plan reads after it: an unchanged file is not spawned again.
        const second = yield* read
        assert.strictEqual(yield* fs.readFileString(counter), 'xx')
        assert.deepStrictEqual(
          second.map(each => [each.provider, each.version]),
          first1.map(each => [each.provider, each.version]),
          'the cached rows are the same rows',
        )
        assert.isTrue(
          second.every(each => each.observedAt >= (row(first1, each.provider)?.observedAt ?? 0)),
          'a cached row is read now, never an older time',
        )
        // An update swaps the executable behind the same path; its new mtime is what makes the row be read again.
        yield* file(path.join(first, 'codex'), script({ pre: record, body: "printf 'codex-cli 0.175.0\n\n'" }))
        const third = yield* read
        assert.strictEqual(yield* fs.readFileString(counter), 'xxx')
        assert.strictEqual(row(third, 'codex')?.version, '0.175.0')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('probes each executable once, from an empty HOME, and never reads a provider profile', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        const counter = path.join(first, 'count')
        // Every probe that inherits a provider profile or a real HOME fails; the count proves one spawn per CLI.
        const guard = `[ -z "$ANTHROPIC_API_KEY" ] && [ -z "$CLAUDE_CONFIG_DIR" ] || exit 8\nprintf x >> '${counter}'`
        yield* file(path.join(first, 'claude'), script({ pre: guard, body: "printf '2.1.314 (Claude Code)\\n'" }))
        yield* file(path.join(first, 'codex'), script({ pre: guard, body: "printf 'codex-cli 0.159.2\\n'" }))
        yield* file(path.join(first, 'opencode'), script({ pre: guard, body: "printf 'opencode v2.4.2\\n'" }))
        // Copilot's real banner is two lines: a version, then a hint.
        yield* file(
          path.join(first, 'copilot'),
          script({ pre: guard, body: `printf 'GitHub Copilot CLI 1.0.98.\\nRun "copilot version" to check for updates.\\n'` }),
        )
        yield* file(path.join(first, 'vibe'), script({ pre: guard, body: "printf 'vibe 3.1.5\\n'" }))
        const rows = yield* inventory({ path: first })
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString(counter), 'xxxxx')
        assert.deepEqual(
          rows.map(each => [each.provider, each.version, each.installedState]),
          [
            ['claude', '2.1.314', 'installed'],
            ['codex', '0.159.2', 'installed'],
            ['opencode', '2.4.2', 'installed'],
            ['copilot', '1.0.98', 'installed'],
            ['vibe', '3.1.5', 'installed'],
          ],
        )
        assert.strictEqual(row(rows, 'claude')?.resolvedPath, path.join(first, 'claude'))
        assert.strictEqual(row(rows, 'codex')?.resolvedPath, path.join(first, 'codex'))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('names every failure state instead of calling an unknown version current', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        // 5: a binary that exits non-zero.
        yield* file(path.join(first, 'claude'), script({ body: "printf 'boom\\n'", exitCode: 3 }))
        // 6: output in no known grammar.
        yield* file(path.join(first, 'codex'), script({ body: "printf 'no version here\\n'" }))
        // 7: never answers. The probe scrubs the environment down to the fixture PATH, so name sleep absolutely.
        yield* file(path.join(first, 'opencode'), script({ body: '/bin/sleep 5' }))
        // 8: a directory named like the CLI is not an executable.
        yield* mkdir(path.join(first, 'copilot'))
        // 9: an executable with the execute bit cleared is not a CLI either.
        yield* file(path.join(first, 'vibe'), script({ body: "printf 'vibe 3.1.5\\n'" }), 0o644)
        // A short limit belongs to the one CLI that never answers: a shell that prints at once can still be started
        // slower than that on a loaded machine, and its row then says `timeout` instead of what it printed.
        const waiting = yield* inventory({ path: first, accounts: { versionProbeTimeoutMs: 300 } })
        assert.include(row(waiting, 'opencode'), { installedState: 'timeout' })
        // Everything else is read with the plugin's own limit, with the CLI that never answers taken out of the way.
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(path.join(first, 'opencode'))
        const rows = yield* inventory({ path: first })
        assert.include(row(rows, 'claude'), { installedState: 'probe-failed' })
        // `boom` names no version, so the row carries no `rawVersion` rather than echoing CLI output.
        assert.isUndefined(row(rows, 'claude')?.rawVersion)
        assert.include(row(rows, 'codex'), { installedState: 'parse-failed' })
        assert.include(row(rows, 'copilot'), { installedState: 'missing' })
        assert.include(row(rows, 'vibe'), { installedState: 'missing' })
        // `version` stays absent unless a grammar matched: never `unknown` dressed as an installed version.
        for (const each of rows) assert.isUndefined(each.version)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a CLI slower than a moment is installed, not reported as a timeout', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        // A Node launcher measures 1.7–2.5 s cold on a real machine: a healthy CLI must not become `timeout`.
        yield* file(path.join(first, 'claude'), script({ pre: '/bin/sleep 1.2', body: "printf '2.1.314 (Claude Code)\\n'" }))
        const rows = yield* inventory({ path: first })
        assert.include(row(rows, 'claude'), { installedState: 'installed', version: '2.1.314' })
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reports the selected copy, its owner evidence, and the copies PATH shadows', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        const second = directory('second')
        const shims = directory('shims')
        // A real Nix store layout, under the scratch root: only an absolute `/nix/store` path proves Nix ownership.
        const storeEntry = 'abc123abc123abc123abc123abc12345-cursor-agent-2026.11.22'
        const home = path.join(second, 'home', '.local', 'share', 'claude', 'versions', '2.1.314')
        const fs = yield* FileSystem.FileSystem
        yield* Effect.forEach([first, second, shims, path.join(first, 'nix', 'store', storeEntry, 'bin'), home], mkdir)
        const storeBinary = path.join(first, 'nix', 'store', storeEntry, 'bin', 'cursor-agent')
        yield* file(storeBinary, script({ body: "printf 'Cursor Agent 2026.11.22-e9042b2\\n'" }))
        // The selected copy is the version-manager shim (a symlink into that store): the shim, not the store, is selected.
        yield* fs.symlink(storeBinary, path.join(shims, 'cursor-agent'))
        // A counted wrapper earlier on PATH wins the selection, so `cursor` is a configured launcher, never the store.
        yield* file(path.join(first, 'cursor-agent'), `#!/bin/sh\nexec '${storeBinary}' "$@"\n`)
        // A native Claude launcher: `binary` from its standalone layout.
        yield* file(path.join(home, 'claude'), script({ body: "printf '2.1.314 (Claude Code)\\n'" }))
        yield* fs.symlink(path.join(home, 'claude'), path.join(first, 'claude'))
        // A second Claude further down PATH, and a codex inside a scratch `nix/store` lookalike that PATH does
        // reach: only an absolute `/nix/store` resolution proves Nix, so that copy is an ordinary file tree.
        const lookalike = path.join(first, 'nix', 'store', storeEntry, 'bin')
        yield* file(path.join(second, 'claude'), script({ body: "printf '1.0.0 (Claude Code)\\n'" }))
        yield* file(path.join(lookalike, 'codex'), script({ body: "printf 'codex-cli 0.159.2\\n'" }))
        yield* fs.symlink(path.join(lookalike, 'codex'), path.join(second, 'codex'))
        const rows = yield* inventory({ path: `${first}:${shims}:${second}:${lookalike}` })
        assert.include(row(rows, 'claude'), { version: '2.1.314', installOwner: 'binary', versionKind: 'semver' })
        assert.deepEqual(row(rows, 'claude')?.shadowedPaths, [path.join(second, 'claude')])
        // The calendar build is a real version, not `unknown`, and the selected wrapper is `manual` with its reason.
        assert.include(row(rows, 'cursor'), { version: '2026.11.22-e9042b2', versionKind: 'calendar', installOwner: 'manual' })
        assert.include(row(rows, 'cursor')?.ownerEvidence, 'does not prove an installer')
        // Both the shim and the store copy behind it are on PATH; the counted wrapper at `first` is what runs.
        assert.deepEqual(
          [...(row(rows, 'cursor')?.shadowedPaths ?? [])].sort(),
          [path.join(shims, 'cursor-agent'), path.join(lookalike, 'cursor-agent')].sort(),
        )
        // A `nix/store` directory outside `/nix/store` is not a Nix installation: the scratch lookalike stays `manual`.
        assert.include(row(rows, 'codex'), { version: '0.159.2', installOwner: 'manual' })
        assert.include(row(rows, 'codex')?.ownerEvidence, 'does not prove an installer')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('keeps registry metadata out of the default read and marks it untrusted when asked', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        yield* file(path.join(first, 'claude'), script({ body: "printf '2.1.314 (Claude Code)\\n'" }))
        const rows = yield* inventory({ path: first })
        assert.include(row(rows, 'claude'), { latestState: 'offline' })
        assert.isUndefined(row(rows, 'claude')?.latest)
        // A missing CLI still has a row: the owner-facing read must say what is not installed.
        assert.include(row(rows, 'vibe'), { installedState: 'missing' })
        assert.isUndefined(row(rows, 'gemini'))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a configured runtime decides the executable, and its argv never reaches the row', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        const store = path.join(first, 'wrapped')
        yield* mkdir(store)
        yield* file(path.join(first, 'codex'), script({ body: "printf '0.1.0\\n'" }))
        const configured = path.join(store, 'runner')
        yield* file(configured, script({ pre: '[ "$1" = "secret-mode" ] || exit 9', body: "printf 'codex-cli 0.159.2\\n'" }))
        const { kernel } = yield* accountsKernel({
          onlyNamedCli: true,
          plugins: [
            definePlugin({
              id: 'fixture-runtime',
              version: '1',
              setup: Effect.succeed([
                contribute(harnessVersionTargets).finalize({
                  name: 'codex',
                  map: targets => Effect.succeed([...targets, { agent: 'codex', protocol: 'codex', binary: configured, args: ['secret-mode'] }]),
                }),
              ]),
            }),
          ],
        })
        const rows = yield* kernel.invoke(harnessVersions, {}).pipe(withEnv({ HOME: first, PATH: first, TMPDIR: first }))
        assert.include(row(rows, 'codex'), { version: '0.159.2', executable: configured, installOwner: 'manual', resolvedPath: configured })
        assert.deepEqual(row(rows, 'codex')?.shadowedPaths, [path.join(first, 'codex')])
        assert.notInclude(JSON.stringify(rows), 'secret-mode')
        assert.notInclude(JSON.stringify(rows), sentinel)
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a CLI outside the versions its runtime was recorded on says which way, against the nearest recorded one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        yield* file(path.join(first, 'claude'), script({ body: "printf '2.9.0 (Claude Code)\\n'" }))
        yield* file(path.join(first, 'codex'), script({ body: "printf 'codex-cli 0.100.0\\n'" }))
        yield* file(path.join(first, 'opencode'), script({ body: "printf 'opencode v2.4.2\\n'" }))
        const target = (protocol: string, tested: ReadonlyArray<string>) => ({ agent: protocol, protocol, binary: protocol, args: [], tested })
        const { kernel } = yield* accountsKernel({
          onlyNamedCli: true,
          plugins: [
            definePlugin({
              id: 'fixture-runtime',
              version: '1',
              setup: Effect.succeed([
                contribute(harnessVersionTargets).finalize({
                  name: 'recorded',
                  map: targets =>
                    Effect.succeed([
                      ...targets,
                      { ...target('claude-code', ['2.1.314', '2.1.332']), binary: 'claude' },
                      target('codex', ['0.174.0']),
                      target('opencode', ['2.4.0', '2.5.0']),
                    ]),
                }),
              ]),
            }),
          ],
        })
        const rows = yield* kernel.invoke(harnessVersions, {}).pipe(withEnv({ HOME: first, PATH: first, TMPDIR: first }))
        assert.include(row(rows, 'claude'), { version: '2.9.0', tested: 'newer', testedAgainst: '2.1.332' })
        assert.include(row(rows, 'codex'), { version: '0.100.0', tested: 'older', testedAgainst: '0.174.0' })
        assert.include(row(rows, 'opencode'), { version: '2.4.2', tested: 'within' })
        assert.notProperty(row(rows, 'copilot') ?? {}, 'tested', 'a runtime that recorded nothing compares nothing')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('recordedOnly reads only the CLIs whose runtime recorded versions, and never spawns the rest', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { directory, file, mkdir, path, root } = yield* fixtureRoot
        const first = directory('first')
        yield* mkdir(first)
        const spawned = path.join(root, 'spawned')
        const record = (name: string) => `printf '${name} ' >> '${spawned}'`
        yield* file(path.join(first, 'claude'), script({ pre: record('claude'), body: "printf '2.9.0 (Claude Code)\\n'" }))
        yield* file(path.join(first, 'codex'), script({ pre: record('codex'), body: "printf 'codex-cli 0.100.0\\n'" }))
        // `notre doctor` compares nothing on a CLI no runtime recorded: its cold `--version` (seconds for some) is pure cost.
        yield* file(path.join(first, 'copilot'), script({ pre: record('copilot'), body: "printf '1.0.0\\n'" }))
        const { kernel } = yield* accountsKernel({
          onlyNamedCli: true,
          plugins: [
            definePlugin({
              id: 'fixture-runtime',
              version: '1',
              setup: Effect.succeed([
                contribute(harnessVersionTargets).finalize({
                  name: 'recorded',
                  map: targets =>
                    Effect.succeed([...targets, { agent: 'claude-code', protocol: 'claude-code', binary: 'claude', args: [], tested: ['2.1.332'] }]),
                }),
              ]),
            }),
          ],
        })
        const rows = yield* kernel.invoke(harnessVersions, { recordedOnly: true }).pipe(withEnv({ HOME: first, PATH: first, TMPDIR: first }))
        assert.deepStrictEqual(
          rows.map(each => [each.provider, each.tested]),
          [['claude', 'newer']],
        )
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString(spawned), 'claude ')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
