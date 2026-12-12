import { denyNetworkWrapper } from '@maocode/host'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const root = new URL('../../../', import.meta.url)

/**
 * VISION 5.11: local agents and cached data stay usable when disconnected. The claim is about a machine with no route
 * out, so every command below runs in the network sandbox this platform has (`sandbox-exec` on macOS, `unshare -rn` on
 * Linux, `denyNetworkWrapper`), against a scratch home: a command that parks on a socket, or a doctor report that does
 * not name the missing network, fails here instead of in someone's hands on a train.
 */
const commandBudget = '10 seconds'

interface Spawned {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/** Runs `node apps/cli/src/main.ts …` under `prefix`, which denies it the network: a real process, one per command. */
const mao = (options: { readonly prefix: ReadonlyArray<string>; readonly args: ReadonlyArray<string>; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    const project = yield* path.fromFileUrl(root)
    const [program, ...rest] = options.prefix
    if (program === undefined) return yield* Effect.die(new Error('no network-deny wrapper'))
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(program, [...rest, 'node', path.join(project, 'apps/cli/src/main.ts'), ...options.args], {
            cwd: project,
            env: options.env,
            extendEnv: true,
            stdin: Stream.make(new Uint8Array()),
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Spawned
      }),
    )
  })

/** One command's answer, or a finding that names the command: a command that hangs past the budget is the bug. */
const answer = (options: Parameters<typeof mao>[0], label: string) =>
  Effect.gen(function* () {
    const ran = yield* Effect.timeoutOption(mao(options), commandBudget)
    assert.isTrue(Option.isSome(ran), `mao ${label} did not answer within ${commandBudget} with no network`)
    return Option.getOrThrow(ran)
  })

/** A scratch installation: one home, one project, and the scripted model that answers a turn without a provider. */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-offline-' })
  const home = path.join(dir, 'home')
  const project = path.join(dir, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  const script = path.join(dir, 'turn.json')
  yield* fs.writeFileString(script, JSON.stringify([{ text: ['Local work answers with no network.'] }]))
  const env = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: project, NOTRECODE_SCRIPTED_MODEL: script }
  return { home, project, env }
})

/** The wrapper this machine resolves, or the reason there is none to test with. */
const wrapper = Effect.gen(function* () {
  const prefix = yield* denyNetworkWrapper(globalThis.process.platform)
  if (Option.isNone(prefix)) return { _tag: 'absent' as const, reason: `this platform (${globalThis.process.platform}) has no network-deny wrapper` }
  // A wrapper that exists but cannot start its child proves nothing: `unshare` on a host that forbids unprivileged user
  // namespaces writes its reason to stderr and exits 1. The Linux boxes run these tests with user namespaces on, so the
  // skip below is a finding there, not a state to live with.
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const [program, ...rest] = prefix.value
  const ran = yield* spawner.spawn(ChildProcess.make(program ?? '', [...rest, 'true'], { stdin: 'ignore' })).pipe(
    Effect.flatMap(child => child.exitCode),
    Effect.scoped,
    Effect.timeoutOption('5 seconds'),
    Effect.orElseSucceed(() => Option.none()),
  )
  if (Option.isNone(ran) || Number(ran.value) !== 0)
    return { _tag: 'absent' as const, reason: `${prefix.value.join(' ')} cannot create a user and network namespace here` }
  return { _tag: 'present' as const, prefix: prefix.value }
})

const DoctorRow = Schema.Struct({
  check: Schema.String,
  status: Schema.String,
  summary: Schema.String,
  hint: Schema.NullOr(Schema.String),
})
const DoctorReport = Schema.Struct({ worst: Schema.String, findings: Schema.Array(DoctorRow) })
const decodeDoctor = Schema.decodeUnknownSync(Schema.fromJsonString(DoctorReport))

describe('mao with no network', () => {
  it.live(
    'a scripted turn, threads list, memory search and backlog add all answer from local state',
    context =>
      Effect.scoped(
        Effect.gen(function* () {
          const sandbox = yield* wrapper
          if (sandbox._tag === 'absent') return context.skip(`environment: ${sandbox.reason}`)
          const dirs = yield* workspace
          const run = (args: ReadonlyArray<string>) => answer({ prefix: sandbox.prefix, args, env: dirs.env }, args.join(' '))

          const turn = yield* run(['-p', 'local work'])
          assert.strictEqual(turn.exitCode, 0, turn.stderr)
          assert.include(turn.stdout, 'Local work answers with no network.')

          const threads = yield* run(['threads', 'list'])
          assert.strictEqual(threads.exitCode, 0, threads.stderr)
          assert.include(threads.stdout, 'local work', 'the thread this machine just ran is listed, so the index is local')

          const noted = yield* run(['memory', 'note', 'the offline note', '--scope', 'project'])
          assert.strictEqual(noted.exitCode, 0, noted.stderr)
          const search = yield* run(['memory', 'search', 'offline'])
          assert.strictEqual(search.exitCode, 0, search.stderr)
          assert.include(search.stdout, 'the offline note', 'the note is found from the local store')

          // The backlog is a built-in that ships disabled: enabling it writes local config and loads it, no network.
          const enabled = yield* run(['plugins', 'enable', 'backlog'])
          assert.strictEqual(enabled.exitCode, 0, enabled.stderr)
          const created = yield* run(['backlog', 'create', '--title', 'offline item'])
          assert.strictEqual(created.exitCode, 0, created.stderr)
          const board = yield* run(['backlog', 'list'])
          assert.strictEqual(board.exitCode, 0, board.stderr)
          assert.include(board.stdout, 'offline item', 'the item is on the board, cached locally')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'doctor reports the network as unreachable, with a hint, instead of hanging',
    context =>
      Effect.scoped(
        Effect.gen(function* () {
          const sandbox = yield* wrapper
          if (sandbox._tag === 'absent') return context.skip(`environment: ${sandbox.reason}`)
          const dirs = yield* workspace
          const ran = yield* answer({ prefix: sandbox.prefix, args: ['doctor', '--json'], env: dirs.env }, 'doctor --json')
          // A doctor that finds a broken toolchain on this box still answers its report: only a crash exits above 1.
          assert.isBelow(ran.exitCode, 2, ran.stderr)
          const report = decodeDoctor(ran.stdout)
          const network = report.findings.find(finding => finding.check === 'network')
          assert.isDefined(network, `doctor has a network row: ${report.findings.map(finding => finding.check).join(', ')}`)
          assert.notStrictEqual(network.status, 'skipped', 'the network is probed on this host')
          assert.match(network.summary, /unreachable|offline|no route/iu)
          assert.isAbove(network.hint?.length ?? 0, 0, 'the row says what to do about it')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})
