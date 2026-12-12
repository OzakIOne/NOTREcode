import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const main = new URL('../src/main.ts', import.meta.url)

/** The recorded session the five commands print: rewritten by `plugins/compute/test/render.test.ts` with `NOTRECODE_SCREENSHOTS=1`. */
const artifact = new URL('../artifacts/compute-session.txt', import.meta.url)

/** One `$ command` block of the session: the command line, then the lines its process printed. */
const block = (command: string, printed: string) => `$ ${command}\n${printed}`

/**
 * plans/17 CP4: the five `mao compute` commands against a running `mao serve` — a real server process, one HTTP/WebSocket
 * call per command, instead of the operations' render specs in-process. Each command's output must equal the block
 * `apps/cli/artifacts/compute-session.txt` records, status lines (stderr, marked `!`) included.
 */
describe('mao compute over mao serve', () => {
  it.live(
    'providers, provision, list, show and release print the recorded session against a running server',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const entry = yield* path.fromFileUrl(main)
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cp4-' })
        yield* fs.writeFileString(
          path.join(home, 'config.json'),
          JSON.stringify({
            // The on-demand workers these commands drive; the local adapter is billed one dollar an hour, so the session
            // reads in dollars.
            // Machine homes go inside this home, not the shared `$TMPDIR/maocode-compute` default, so nothing outlives the test.
            fleet: { enabled: true, compute: { enabled: true, local: { enabled: true, costMicrosPerHour: 1_000_000, homeRoot: path.join(home, 'machines') } } },
            server: { tokens: [{ token: 'secret:T', participant: { id: 'cp4', kind: 'human' } }] },
          }),
        )
        const env = { NOTRECODE_HOME: home, NOTRECODE_PROJECT: home, NOTRECODE_SECRET_T: 'token' }
        const child = (args: ReadonlyArray<string>) => spawner.spawn(ChildProcess.make(process.execPath, [entry, ...args], { cwd: home, env, extendEnv: true }))
        /** One `mao` run: its stdout, then its stderr lines marked `!`, the way the render spec prints a status line. */
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const running = yield* child(args)
            const [stdout, stderr, code] = yield* Effect.all(
              [Stream.mkString(Stream.decodeText(running.stdout)), Stream.mkString(Stream.decodeText(running.stderr)), running.exitCode],
              { concurrency: 'unbounded' },
            )
            if (Number(code) !== 0) return yield* Effect.die(new Error(`mao ${args.join(' ')} exited ${code}: ${stderr}`))
            const lines = [...stdout.split('\n'), ...stderr.split('\n').map(line => `! ${line}`)]
            return lines.filter(line => line !== '' && line !== '! ').join('\n')
          })

        const serve = yield* child(['serve', '--port', '0'])
        // Its log goes nowhere: drain both pipes so a full one never stops the server mid-session.
        yield* Effect.forkScoped(Stream.runDrain(serve.stderr))
        const bound = yield* Deferred.make<string>()
        yield* Effect.forkScoped(
          serve.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.runForEach(line => (line.startsWith('http://') ? Deferred.succeed(bound, line) : Effect.void)),
          ),
        )
        // `--port 0` picks a port, so every command names the server it is not configured with (`server.host:server.port`).
        const url = yield* Deferred.await(bound)
        const at = (args: ReadonlyArray<string>) => mao([...args, '--remote-url', url])

        const providers = yield* at(['compute', 'providers'])
        const provisioned = yield* at([
          'compute',
          'provision',
          '--provider',
          'local',
          '--id',
          'gpu-1',
          '--labels',
          'gpu',
          '--cpu',
          '2',
          '--idle-ttl-ms',
          '600000',
        ])
        const listed = yield* at(['compute', 'list'])
        // While gpu-1's worker is up: the coordinator's own rows, and the totals summed from them on stderr.
        const workers = yield* at(['fleet', 'workers'])
        const shown = yield* at(['compute', 'show', 'gpu-1'])
        const releasedLine = yield* at(['compute', 'release', 'gpu-1', '--confirm'])

        const printed: ReadonlyArray<readonly [string, string]> = [
          ['mao compute providers', providers],
          ['mao compute provision --provider local --id gpu-1 --labels gpu --cpu 2 --idle-ttl-ms 600000', provisioned],
          ['mao compute list', listed],
          ['mao compute show gpu-1', shown],
          ['mao compute release gpu-1 --confirm', releasedLine],
        ]

        assert.include(workers, 'gpu-1')
        assert.match(workers, /^! 1 worker · 2 slots · \d+ cpus · \d+ cached blobs · `mao tests run` plans against these$/mu)

        const recorded = yield* fs.readFileString(yield* path.fromFileUrl(artifact))
        assert.strictEqual(`${printed.map(([command, output]) => block(command, output)).join('\n\n')}\n`, recorded)

        // A stopped worker stays in the record and says so: `--state released` names it, `--state ready` names none. The
        // session above is the receipt; this is the failed/stopped distinction, kept out of the recorded blocks.
        const released = yield* at(['compute', 'list', '--state', 'released'])
        assert.include(released, 'gpu-1')
        assert.include(released, 'released')
        const ready = yield* at(['compute', 'list', '--state', 'ready'])
        assert.include(ready, 'no machines; `mao compute provision --provider local` starts one')
        assert.notInclude(ready, 'gpu-1')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // 120 s: one `mao serve` boots the server profile (fleet, compute, runs, sqlite, one worker per machine) and five `mao`
    // processes start, one per command.
    120_000,
  )
})
