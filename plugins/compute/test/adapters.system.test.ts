import { assert, describe, it } from '@effect/vitest'
import { dockerComputePlugin } from '@maocode/compute-docker'
import { localComputePlugin } from '@maocode/compute-local'
import { sshComputePlugin } from '@maocode/compute-ssh'
import { fleetEnroll, fleetRun, fleetWorkers } from '@maocode/fleet'
import { contribute, definePlugin, type KernelShape } from '@maocode/kernel'
import { Effect, FileSystem, Path, Ref } from 'effect'
import { computeProvision, computeRelease } from '../src/index.ts'
import { boot, coordinator, platformLayer, type Scratch, scratch } from './harness.ts'

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

const readHello = 'IFS= read -r line < hello.txt; printf "%s\\n" "$line"'

/** Remembers each enrollment token, so a test can look for it where it must not be. */
const tokenTap = (tokens: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: 'token-tap',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(fleetEnroll).observe({
        name: 'tokens',
        tap: event => (event._tag === 'Succeeded' ? Ref.update(tokens, all => [...all, event.output.token]) : Effect.void),
      }),
    ]),
  })

const workerMain = Effect.flatMap(Path.Path, path => path.fromFileUrl(new URL(import.meta.resolve('@maocode/fleet/worker-main'))))

/** The provider's whole life on real OS processes: provision, run a command on the machine by label, release. */
const lifecycle = (kernel: KernelShape, provider: string, workspace: string) =>
  Effect.gen(function* () {
    const machine = yield* kernel.invoke(computeProvision, { provider, machineId: `${provider}-1`, spec: { labels: [provider] } })
    assert.deepStrictEqual([machine.state, machine.workerId], ['ready', `${provider}-1`])
    // The run ships the workspace it names to the worker: without one, `hello.txt` is not there to read.
    const ran = yield* kernel.invoke(fleetRun, { command: readHello, labels: [provider], workspace })
    assert.deepStrictEqual([ran.result.ranOn, ran.result.stdout], [`${provider}-1`, 'hello from the workspace\n'])
    const released = yield* kernel.invoke(computeRelease, { machineId: machine.id, confirm: true })
    assert.strictEqual(released.state, 'released')
    assert.isFalse((yield* kernel.invoke(fleetWorkers, {})).some(worker => worker.id === machine.id))
    return machine
  })

/** Writes an executable shell script; it uses builtins and absolute paths only. */
const script = (dir: Scratch, name: string, body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(dir.root, name)
    yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`)
    yield* fs.chmod(file, 0o755)
    return file
  })

describe('compute adapters on real processes', () => {
  it.live(
    'compute-local: the worker is its own OS process, joins with the token from its environment, and is gone after release',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const kernel = yield* boot({
            dir,
            coordinator: yield* coordinator,
            adapters: [localComputePlugin({ homeRoot: dir.homes, nodePath: process.execPath })],
          })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* lifecycle(kernel, 'local', dir.workspace)
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'local-1')))
        }),
      ),
    // 15 s: one Node worker process boots (~1 s, more under load) and joins over a real socket.
    15_000,
  )

  it.live(
    'compute-ssh: a fake ssh runs the remote script here; the token travels on stdin and never on any command line',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const argvLog = path.join(dir.root, 'ssh-argv.log')
          // Logs its arguments, keeps the last one (the remote script) and runs it with this shell, stdin included. Job
          // control gives the worker its own process group, as a process on a remote host is not a child of ssh.
          const fakeSsh = yield* script(dir, 'ssh', `printf '%s\\n' "$*" >> '${argvLog}'\nwhile [ "$#" -gt 1 ]; do shift; done\nexec /bin/sh -c "set -m\n$1"`)
          const tokens = yield* Ref.make<ReadonlyArray<string>>([])
          const kernel = yield* boot({
            dir,
            coordinator: yield* coordinator,
            extra: [tokenTap(tokens)],
            adapters: [
              sshComputePlugin({
                sshPath: fakeSsh,
                hosts: [{ name: 'box', target: 'me@box', homeRoot: dir.homes, workerCommand: [process.execPath, yield* workerMain, '--url', '{url}'] }],
              }),
            ],
          })
          yield* lifecycle(kernel, 'ssh', dir.workspace)
          const argv = yield* fs.readFileString(argvLog)
          assert.include(argv, '-o BatchMode=yes')
          assert.include(argv, 'me@box')
          const token = (yield* Ref.get(tokens))[0] ?? 'missing'
          assert.notInclude(argv, token)
          assert.isFalse(yield* fs.exists(path.join(dir.homes, 'ssh-1')))
        }),
      ),
    // 15 s: the fake ssh starts one Node worker process.
    15_000,
  )

  it.live(
    'compute-docker: a fake docker CLI gets `--env NOTRECODE_ENROLLMENT_TOKEN` with the value only in its environment',
    () =>
      live(
        Effect.gen(function* () {
          const dir = yield* scratch
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const argvLog = path.join(dir.root, 'docker-argv.log')
          const pidFile = path.join(dir.root, 'container.pid')
          // `run`: logs argv and whether the token is in the environment, then starts what follows the image here.
          // `rm`: stops that process. The image is `fake-image`.
          const fakeDocker = yield* script(
            dir,
            'docker',
            [
              `printf '%s\\n' "$*" >> '${argvLog}'`,
              `if [ "$1" = rm ]; then if [ -f '${pidFile}' ]; then read -r pid < '${pidFile}'; kill "$pid" 2>/dev/null; fi; exit 0; fi`,
              `if [ -n "$NOTRECODE_ENROLLMENT_TOKEN" ]; then printf 'token-env=set\\n' >> '${argvLog}'; fi`,
              'while [ "$#" -gt 0 ] && [ "$1" != fake-image ]; do shift; done',
              'shift',
              // Job control gives the worker its own process group, as a container is not a child of the docker CLI.
              'set -m',
              `"$@" </dev/null >/dev/null 2>&1 &`,
              `printf '%s\\n' "$!" > '${pidFile}'`,
            ].join('\n'),
          )
          const tokens = yield* Ref.make<ReadonlyArray<string>>([])
          const kernel = yield* boot({
            dir,
            coordinator: yield* coordinator,
            extra: [tokenTap(tokens)],
            adapters: [
              dockerComputePlugin({
                dockerPath: fakeDocker,
                image: 'fake-image',
                hostAlias: null,
                command: [process.execPath, yield* workerMain, '--url', '{url}'],
                workerHome: path.join(dir.homes, 'docker-1'),
              }),
            ],
          })
          yield* lifecycle(kernel, 'docker', dir.workspace)
          const argv = yield* fs.readFileString(argvLog)
          assert.include(argv, '--env NOTRECODE_ENROLLMENT_TOKEN')
          assert.include(argv, 'token-env=set')
          assert.include(argv, 'rm --force maocode-compute-docker-1')
          assert.notInclude(argv, (yield* Ref.get(tokens))[0] ?? 'missing')
        }),
      ),
    // 15 s: the fake docker starts one Node worker process.
    15_000,
  )
})
