import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Sink, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CheckoutUpdate } from '../src/checkout-update.ts'
import { Sources } from '../src/sources.ts'

/**
 * An update whose ref-moving step outlives its wait (plans/work/runtime-hardening.md, orchestrator's mail `350ae16c`): `jj
 * new` may still move the checkout after the update stopped waiting, so the update cannot tell what it runs from, and a
 * restart planned over an unbuilt `notre` command would put the server on one. git runs for real; jj is answered from
 * memory (AGENTS.md, Toolchain 6), and the move it answers is the one `checkout-update.system.test.ts` runs against the
 * real jj. A command this file does not answer fails it.
 */

const identity = ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false']

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Sources.runCommand({ command: 'git', args: [...identity, ...args], cwd, hint: 'git is required for this test' })

const commit = (repository: string, file: string, message: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(repository, file), `${message}\n`)
    yield* git(repository, 'add', '.')
    yield* git(repository, 'commit', '--quiet', '-m', message)
  })

const printed = (stdout: string) => Stream.encodeText(Stream.make(stdout))

/** One jj answer: what it printed, and whether it ever says it ended. */
const handle = (options: { readonly stdout: string; readonly ended: boolean }) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: options.ended ? Effect.succeed(ChildProcessSpawner.ExitCode(0)) : Effect.never,
    exitStatus: options.ended ? Effect.succeed({ _tag: 'Exited', code: ChildProcessSpawner.ExitCode(0) }) : Effect.never,
    isRunning: Effect.succeed(!options.ended),
    kill: () => Effect.void,
    stdin: Sink.drain,
    stdout: printed(options.stdout),
    stderr: Stream.empty,
    all: printed(options.stdout),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  })

describe('Update notrecode: a move that outlives its wait', () => {
  // Real git and two commits, and a bound over the move's own default wait: the update must answer without one.
  it.live(
    'reports the step unfinished, installs and builds nothing, and plans no restart',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-move-' })
        const origin = path.join(root, 'origin')
        const checkout = path.join(root, 'checkout')
        yield* fs.makeDirectory(origin)
        yield* git(origin, 'init', '--quiet', '--initial-branch=main')
        yield* commit(origin, 'README.md', 'chore: first revision')
        yield* git(root, 'clone', '--quiet', origin, checkout)
        const startedOn = yield* git(checkout, 'rev-parse', 'HEAD')
        // A land that changes the dependencies, fetched into the checkout but not yet moved onto.
        yield* commit(origin, 'pnpm-lock.yaml', 'feat: one')
        const to = yield* git(origin, 'rev-parse', 'HEAD')
        // A fetch that brought it, as Check for updates does: the update then finds the trunk fetched already.
        yield* git(checkout, 'fetch', '--quiet', 'origin')
        // A jj checkout, and the build script every checkout builds its command with.
        yield* fs.makeDirectory(path.join(checkout, '.jj'))
        yield* fs.makeDirectory(path.join(checkout, 'apps', 'cli'), { recursive: true })
        yield* fs.writeFileString(path.join(checkout, 'apps', 'cli', 'build.ts'), '// what an update builds\n')

        const real = yield* ChildProcessSpawner.ChildProcessSpawner
        const inMemory = ChildProcessSpawner.make(command => {
          if (!ChildProcess.isStandardCommand(command)) return Effect.die(new Error(`not one command: ${command._tag}`))
          if (command.command === 'git') return real.spawn(command)
          const cwd = command.options.cwd ?? checkout
          const said = command.args.join(' ')
          // An install or a build while the move is unfinished is the fault this test is about.
          if (command.command !== 'jj') return Effect.die(new Error(`nothing may run ${command.command} ${said}`))
          // What `jj new <to>` leaves behind: the checkout on the revision, and a command that outlives any wait.
          if (command.args.includes('new'))
            return Effect.as(
              Effect.ignore(Effect.provideService(git(cwd, 'reset', '--hard', to), ChildProcessSpawner.ChildProcessSpawner, real)),
              handle({ stdout: '', ended: false }),
            )
          if (command.args.includes('op')) return Effect.succeed(handle({ stdout: '1767225600\n', ended: true }))
          if (command.args.includes('diff')) return Effect.succeed(handle({ stdout: '', ended: true }))
          if (command.args.includes('log')) return Effect.succeed(handle({ stdout: `${to}\n`, ended: true }))

          return Effect.die(new Error(`jj ${said}: no answer here: run it against the real jj in checkout-update.system.test.ts first`))
        })
        const update = yield* Effect.provideService(
          CheckoutUpdate.make({
            checkout,
            remote: 'origin',
            branch: 'main',
            startedOn,
            moveTimeout: '50 millis',
            restartPlan: Effect.succeed({ by: 1234, whenIdle: false }),
          }),
          ChildProcessSpawner.ChildProcessSpawner,
          inMemory,
        )
        const applied = yield* update.apply()

        assert.strictEqual(applied.to, to.slice(0, 8), 'the move did what it could before the update stopped waiting')
        assert.deepStrictEqual(applied.ran, [], 'nothing was installed or built on a checkout an unfinished move holds')
        assert.match(applied.problem ?? '', /jj new did not finish in time and is left to finish/u)
        // The repair the update left is the way to finish by hand, and the one next step names it.
        const marker = path.join(checkout, '.git', 'notrecode-update.sh')
        assert.isTrue(yield* fs.exists(marker), 'the script that finishes the move stays')
        assert.include(applied.next.join('\n'), `sh ${marker}`)
        assert.include(applied.next.join('\n'), 'node apps/cli/build.ts --no-binaries')
        assert.strictEqual(applied.status.restart, 1, 'the checkout holds a revision the server does not run')
        assert.isNull(applied.status.restartPlan, 'and no restart is planned onto a command that is not built')
        assert.isTrue(applied.status.canApply, 'Update again finishes it')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
