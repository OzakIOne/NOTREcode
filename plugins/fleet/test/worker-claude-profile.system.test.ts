import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { ConfigProvider, Deferred, Effect, FileSystem, Path, Ref, Stream } from 'effect'
import { type FleetExecEvent, fleetExec } from '../src/contracts.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live, makeWorkspace } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * Every test here boots a worker over a real loopback WebSocket and spawns a real program, so a loaded machine can spend
 * over a second starting one. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 15_000

/**
 * The private selector `RunStream` carries to bind the final program to a worker-local Claude profile: the value is the
 * opaque account id the worker's own `claude-profiles.json` names. It is a wire name, so it is spelled here rather than
 * imported: a coordinator sets it, a worker reads it, and nothing else may.
 */
const selectorVariable = 'NOTRECODE_FLEET_CLAUDE_PROFILE'
const profileAlias = 'CLAUDE_WORK'
const fixtureToken = 'fixture-token-value'

/**
 * The official CLI under test, standing in for `claude`: a shell script on the worker's trusted `PATH` that reports what
 * it was launched with and never prints the token itself, only whether it matches the fixture. Printed markers are the
 * whole assertion surface: what reached the final child, and what did not.
 */
const fixtureCli = [
  '#!/bin/sh',
  'if [ "$CLAUDE_CODE_OAUTH_TOKEN" = "' + fixtureToken + '" ]; then echo "token:matches"; else echo "token:differs"; fi',
  'echo "token-state:${CLAUDE_CODE_OAUTH_TOKEN:+present}"',
  'echo "config:${CLAUDE_CONFIG_DIR:-unset}"',
  'echo "key:${ANTHROPIC_API_KEY:-unset}"',
  'echo "auth-token:${ANTHROPIC_AUTH_TOKEN:-unset}"',
  'echo "given:${MAO_GIVEN:-unset}"',
  'echo "loader:${LD_PRELOAD:-unset}"',
  'echo "path:${PATH:-unset}"',
  'echo "marker:${NOTRECODE_FLEET_CLAUDE_PROFILE:-unset}"',
  'echo "args:$*"',
].join('\n')

/** What a worker home holds for one bound account: the profile dir, the secret file, the fixture CLI and its registry. */
const makeFixture = Effect.fn('claude profile fixture')(function* (input: {
  /** Write no registry at all when false: the opt-in is absent, which is the worker's default. */
  readonly binding: boolean
  /** A profile directory another account can read is refused. */
  readonly profileMode?: number | undefined
  /** A registry that is a symbolic link to a file outside the home is refused. */
  readonly registryIsSymlink?: boolean | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-claude-worker-' })
  const secretsDir = path.join(home, 'secrets')
  yield* fs.makeDirectory(secretsDir, { recursive: true, mode: 0o700 })
  const secretFile = path.join(secretsDir, profileAlias)
  yield* fs.writeFileString(secretFile, `${fixtureToken}\n`, { mode: 0o600 })
  yield* fs.chmod(secretFile, 0o600)
  const profileDir = path.join(home, 'profiles', 'account-1')
  yield* fs.makeDirectory(profileDir, { recursive: true })
  // `makeDirectory` applies `mode` only on create and the umask narrows it: the fixture pins what it meant.
  yield* fs.chmod(profileDir, input.profileMode ?? 0o700)
  const bin = path.join(home, 'fixture-bin')
  yield* fs.makeDirectory(bin, { recursive: true })
  const cli = path.join(bin, 'claude')
  yield* fs.writeFileString(cli, fixtureCli)
  yield* fs.chmod(cli, 0o755)
  const registryFile = path.join(home, 'claude-profiles.json')
  const document = JSON.stringify({ 'account-1': { profileDir, alias: profileAlias } })
  if (input.binding) {
    if (input.registryIsSymlink === true) {
      const elsewhere = path.join(home, 'elsewhere.json')
      yield* fs.writeFileString(elsewhere, document, { mode: 0o600 })
      yield* fs.chmod(elsewhere, 0o600)
      yield* fs.symlink(elsewhere, registryFile)
    } else {
      yield* fs.writeFileString(registryFile, document, { mode: 0o600 })
      yield* fs.chmod(registryFile, 0o600)
    }
  }
  return { home, profileDir, bin, registryFile }
})

/**
 * One worker in this process on a real loopback socket, whose own environment is the fixture's: `PATH` names the fixture
 * bin directory, so the trusted lookup is the worker's and not the machine's, and the coordinator's `env` is never
 * consulted for it.
 */
const startProfileWorker = Effect.fn('claude profile worker')(function* (input: {
  readonly workerId: string
  readonly homeDirectory: string
  readonly trustedPath: string
}) {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const kernel = yield* makeKernel([fleetPlugin({ coordinator })])
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const joined = yield* Deferred.make<void>()
  /** Every coordinator frame this worker served, serialized: what crossed the socket, and what it may not carry. */
  const frames = yield* Ref.make<ReadonlyArray<string>>([])
  yield* Effect.forkScoped(
    Effect.scoped(
      runWorker({
        url: enrollment.url,
        token: enrollment.token,
        workerId: input.workerId,
        homeDirectory: input.homeDirectory,
        onJoined: Deferred.succeed(joined, undefined),
        onMessage: message => Ref.update(frames, current => [...current, JSON.stringify(message)]),
      }),
    ).pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { PATH: input.trustedPath } }))),
  )
  yield* Deferred.await(joined)
  return { coordinator, kernel, frames }
})

const stdoutOf = (events: ReadonlyArray<FleetExecEvent>) => events.flatMap(event => (event._tag === 'Stdout' ? [event.text] : [])).join('')

const stderrOf = (events: ReadonlyArray<FleetExecEvent>) => events.flatMap(event => (event._tag === 'Stderr' ? [event.text] : [])).join('')

describe('fleet worker claude profile', () => {
  // 15 s: a real worker over a loopback WebSocket plus a real `sh` program from the fixture bin directory.
  it.live(
    'a scoped runtime resolves an alias only on its worker: the final claude launch carries the bound token and none of the coordinator environment',
    () =>
      live(
        Effect.gen(function* () {
          const fixture = yield* makeFixture({ binding: true })
          const worker = yield* startProfileWorker({ workerId: 'claude-1', homeDirectory: fixture.home, trustedPath: fixture.bin })
          const workspace = yield* makeWorkspace([])
          const collected = Array.from(
            yield* Stream.runCollect(
              worker.kernel.stream(fleetExec, {
                workerId: 'claude-1',
                binary: 'claude',
                args: ['-p', 'hello'],
                // The selector is the opaque account id; everything around it is an override that must not reach the CLI.
                env: {
                  [selectorVariable]: 'account-1',
                  MAO_GIVEN: 'from-coordinator',
                  PATH: '/coordinator/bin',
                  LD_PRELOAD: '/coordinator/loader.so',
                  ANTHROPIC_API_KEY: 'coordinator-key',
                  ANTHROPIC_AUTH_TOKEN: 'coordinator-auth-token',
                  CLAUDE_CODE_OAUTH_TOKEN: 'coordinator-token',
                  CLAUDE_CONFIG_DIR: '/coordinator/claude',
                },
                // The setup program is not the launch: the marker leaves before it, so it cannot see the selector.
                setup: [process.execPath, '-e', `console.log('setup-marker:' + (process.env.${selectorVariable} === undefined ? 'unset' : 'set'))`],
                workspace: workspace.root,
                timeoutMs: 10_000,
              }),
            ),
          )
          const stdout = stdoutOf(collected)
          assert.include(stdout, 'token:matches', 'the CLI got the worker-local token, not the coordinator override')
          assert.include(stdout, 'token-state:present')
          assert.include(stdout, `config:${fixture.profileDir}`, 'the profile directory is pinned to the approved one')
          assert.include(stdout, 'key:unset', 'an inherited API key would bill the API instead of the subscription')
          assert.include(stdout, 'auth-token:unset')
          assert.include(stdout, `path:${fixture.bin}`, 'the child runs with the trusted worker PATH, never the coordinator one')
          assert.include(stdout, 'loader:unset', 'no loader variable reaches this spawn')
          assert.include(stdout, 'given:unset', 'the coordinator environment is not the launch environment')
          assert.include(stdout, 'marker:unset', 'the selector is a worker marker, not a child variable')
          assert.include(stdout, 'args:-p hello', 'the program arguments are passed verbatim')
          assert.include(stderrOf(collected), 'setup-marker:unset', 'setup never sees the selector')
          assert.deepStrictEqual(collected.at(-1), { _tag: 'Exited', exitCode: 0, signal: null, timedOut: false, ranOn: 'claude-1' })
          // The value lives in the worker's own secrets file: neither the socket nor the caller ever carries it.
          assert.notInclude((yield* Ref.get(worker.frames)).join('\n'), fixtureToken)
          assert.notInclude(stdout, fixtureToken)
        }),
      ),
    deadline,
  )

  // 15 s: a real worker over a loopback WebSocket, refused before anything is spawned.
  it.live(
    'a selector no binding names, a registry that is a link and a profile others can read all refuse to launch',
    () =>
      live(
        Effect.gen(function* () {
          const unbound = yield* makeFixture({ binding: false })
          const absent = yield* startProfileWorker({ workerId: 'claude-absent', homeDirectory: unbound.home, trustedPath: unbound.bin })
          const workspace = yield* makeWorkspace([])
          const unknown = yield* Effect.flip(
            Stream.runCollect(
              absent.kernel.stream(fleetExec, {
                workerId: 'claude-absent',
                binary: 'claude',
                args: ['-p', 'hello'],
                env: { [selectorVariable]: 'account-1' },
                workspace: workspace.root,
              }),
            ),
          )
          assert.strictEqual(unknown._tag, 'FleetFailure')
          assert.include(unknown._tag === 'FleetFailure' ? unknown.message : '', 'claude-profiles.json')
          // The worker says the file to write, and the reason the launch is refused: no fallback to the worker's own auth.
          assert.include(unknown._tag === 'FleetFailure' ? unknown.message : '', 'Write')

          // A registry that names another account does not lend this one its binding.
          const bound = yield* makeFixture({ binding: true })
          const boundWorker = yield* startProfileWorker({ workerId: 'claude-bound', homeDirectory: bound.home, trustedPath: bound.bin })
          const unknownId = yield* Effect.flip(
            Stream.runCollect(
              boundWorker.kernel.stream(fleetExec, {
                workerId: 'claude-bound',
                binary: 'claude',
                args: ['-p', 'hello'],
                env: { [selectorVariable]: 'account-9' },
                workspace: workspace.root,
              }),
            ),
          )
          assert.include(unknownId._tag === 'FleetFailure' ? unknownId.message : '', 'account-9')

          const linked = yield* makeFixture({ binding: true, registryIsSymlink: true })
          const linkedWorker = yield* startProfileWorker({ workerId: 'claude-linked', homeDirectory: linked.home, trustedPath: linked.bin })
          const symlinked = yield* Effect.flip(
            Stream.runCollect(
              linkedWorker.kernel.stream(fleetExec, {
                workerId: 'claude-linked',
                binary: 'claude',
                args: ['-p', 'hello'],
                env: { [selectorVariable]: 'account-1' },
                workspace: workspace.root,
              }),
            ),
          )
          assert.include(symlinked._tag === 'FleetFailure' ? symlinked.message : '', 'symbolic link')

          const shared = yield* makeFixture({ binding: true, profileMode: 0o755 })
          const sharedWorker = yield* startProfileWorker({ workerId: 'claude-shared', homeDirectory: shared.home, trustedPath: shared.bin })
          const readable = yield* Effect.flip(
            Stream.runCollect(
              sharedWorker.kernel.stream(fleetExec, {
                workerId: 'claude-shared',
                binary: 'claude',
                args: ['-p', 'hello'],
                env: { [selectorVariable]: 'account-1' },
                workspace: workspace.root,
              }),
            ),
          )
          assert.include(readable._tag === 'FleetFailure' ? readable.message : '', 'owner')
        }),
      ),
    deadline,
  )

  // 15 s: a real worker over a loopback WebSocket, refused before a spawn it would otherwise have made.
  it.live(
    'a selector on any other program, a coordinator-supplied CLI path and an auth-changing argument are all refused',
    () =>
      live(
        Effect.gen(function* () {
          const fixture = yield* makeFixture({ binding: true })
          const worker = yield* startProfileWorker({ workerId: 'claude-bad', homeDirectory: fixture.home, trustedPath: fixture.bin })
          const workspace = yield* makeWorkspace([])
          const refused = (binary: string, args: ReadonlyArray<string>) =>
            Effect.map(
              Effect.flip(
                Stream.runCollect(
                  worker.kernel.stream(fleetExec, {
                    workerId: 'claude-bad',
                    binary,
                    args,
                    env: { [selectorVariable]: 'account-1' },
                    workspace: workspace.root,
                  }),
                ),
              ),
              failure => (failure._tag === 'FleetFailure' ? failure : { message: '', hint: '' }),
            )

          const otherProgram = yield* refused(process.execPath, ['-e', '0'])
          assert.include(otherProgram.message, 'launches only the official claude CLI', 'a selector may only launch Claude Code')
          assert.notInclude(otherProgram.message, 'NotFound', 'it was refused, not attempted')

          const suppliedPath = yield* refused(`${fixture.bin}/claude`, ['-p', 'hello'])
          assert.include(
            suppliedPath.message,
            'launches only the official claude CLI',
            'the CLI is resolved from the trusted worker PATH, never named by the coordinator',
          )
          assert.notInclude(suppliedPath.message, 'NotFound')

          const authArgument = yield* refused('claude', ['--settings', '/coordinator/settings.json'])
          assert.include(authArgument.message, 'settings')

          const tokenArgument = yield* refused('claude', ['--oauth-token', 'coordinator-token'])
          assert.include(tokenArgument.message, 'oauth-token')
        }),
      ),
    deadline,
  )

  // 15 s: a real worker over a loopback WebSocket plus a real `node` process.
  it.live(
    'a plain worker command still runs, with the coordinator environment, on a home that keeps no registry',
    () =>
      live(
        Effect.gen(function* () {
          const fixture = yield* makeFixture({ binding: false })
          const worker = yield* startProfileWorker({ workerId: 'plain-1', homeDirectory: fixture.home, trustedPath: fixture.bin })
          const workspace = yield* makeWorkspace([])
          const collected = Array.from(
            yield* Stream.runCollect(
              worker.kernel.stream(fleetExec, {
                workerId: 'plain-1',
                binary: process.execPath,
                args: ['-e', 'console.log("given:" + process.env.MAO_GIVEN)'],
                env: { MAO_GIVEN: 'plain' },
                workspace: workspace.root,
                timeoutMs: 10_000,
              }),
            ),
          )
          assert.include(stdoutOf(collected), 'given:plain', 'the ordinary run keeps the coordinator environment')
          assert.deepStrictEqual(collected.at(-1), { _tag: 'Exited', exitCode: 0, signal: null, timedOut: false, ranOn: 'plain-1' })
        }),
      ),
    deadline,
  )
})
