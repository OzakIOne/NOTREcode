import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { testWebDirectory } from '@notrecode/cli-testing/served'
import { Deferred, Duration, Effect, Fiber, FileSystem, Option, Path, Ref, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const root = new URL('../../../', import.meta.url)

/** Starts `notre serve --port 0` from a built artifact and returns its first stdout line (the URL), then stops it. */
const firstServeLine = (command: ReadonlyArray<string>, env: Record<string, string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [binary = 'node', ...rest] = command
      const child = yield* spawner.spawn(ChildProcess.make(binary, [...rest, 'serve', '--port', '0'], { cwd, env, extendEnv: true }))
      const stderr = yield* Effect.forkScoped(Stream.mkString(Stream.decodeText(child.stderr)))
      const line = yield* child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead, Effect.timeout(Duration.seconds(60)))
      if (Option.isSome(line)) return line.value
      yield* child.exitCode

      return `exited without a URL: ${yield* Fiber.join(stderr)}`
    }),
  )

/** Starts `notre serve --port 0` from a built artifact, waits for its URL, opens a dead share link, then stops it with `signal`, keeping both streams. */
const stoppedBy = (options: {
  readonly command: ReadonlyArray<string>
  readonly env: Record<string, string>
  readonly cwd: string
  readonly signal: 'SIGTERM' | 'SIGINT'
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const [binary = 'node', ...rest] = options.command
      const child = yield* spawner.spawn(ChildProcess.make(binary, [...rest, 'serve', '--port', '0'], { cwd: options.cwd, env: options.env, extendEnv: true }))
      const stderr = yield* Effect.forkScoped(Stream.mkString(Stream.decodeText(child.stderr)))
      const lines = yield* Ref.make<ReadonlyArray<string>>([])
      const bound = yield* Deferred.make<string>()
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach(line => (line.startsWith('http://') ? Deferred.succeed(bound, line).pipe(Effect.asVoid) : Ref.update(lines, all => [...all, line]))),
        Effect.forkScoped,
      )
      const url = yield* Deferred.await(bound).pipe(Effect.timeoutOption(Duration.seconds(60)))
      if (Option.isNone(url)) return yield* Effect.die(new Error(`notre serve exited ${yield* child.exitCode} before printing its address`))
      const deadLink = yield* (yield* HttpClient.HttpClient).get(`${url.value}/share/none`)
      yield* child.kill({ killSignal: options.signal })

      return { deadLink, code: Number(yield* child.exitCode), stderr: yield* Fiber.join(stderr), stdout: yield* Ref.get(lines) }
    }),
  )

describe('notre serve from the build', () => {
  it.live(
    'binds and prints its URL from the Node bundle and from the Bun bytecode binary',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const project = yield* path.fromFileUrl(root)
          const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-bundle-serve-' })
          const dist = path.join(work, 'dist')
          const home = path.join(work, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            JSON.stringify({ server: { tokens: [{ token: 'secret:SERVE_TEST', participant: { id: 'test', kind: 'human' } }] } }),
          )
          const env = { NOTRECODE_HOME: home, NOTRECODE_SECRET_SERVE_TEST: 'serve-test-only' }

          const built = yield* spawner.exitCode(
            ChildProcess.make('node', [path.join(project, 'apps/cli/build.ts'), '--web-dir', yield* testWebDirectory, '--out-dir', dist], {
              cwd: project,
              stdout: 'ignore',
              stderr: 'inherit',
            }),
          )
          assert.strictEqual(built, 0)

          // The server measures the disk in a child of the same bundle: a build that ships no such entry falls back to the
          // slow walk in the server's own process, which no reader would notice.
          const measured = path.join(work, 'measured')
          yield* fs.makeDirectory(measured)
          yield* fs.writeFileString(path.join(measured, 'one.txt'), 'one')
          const request = JSON.stringify({
            roots: [{ id: 'measured', path: measured, label: 'measured', kind: 'other', source: 'config' }],
            maxFiles: 10,
            deferDependencies: false,
          })
          const walked = yield* spawner.string(
            ChildProcess.make('node', [path.join(dist, 'notre.mjs'), '__disk-walk'], {
              cwd: work,
              env,
              extendEnv: true,
              stdin: Stream.encodeText(Stream.make(request)),
            }),
          )
          assert.include(walked, '"kind":"end","files":1,', 'the bundle carries the disk walk')

          assert.match(yield* firstServeLine(['node', path.join(dist, 'notre.mjs')], env, work), /^http:\/\/127\.0\.0\.1:\d+$/u)
          const binary = path.join(dist, 'notre-bun-bytecode')
          // The build skips the binary where Bun is missing; where it is built, it must serve like the bundle.
          if (yield* fs.exists(binary)) assert.match(yield* firstServeLine([binary], env, work), /^http:\/\/127\.0\.0\.1:\d+$/u)

          // A service manager stops `notre serve` with SIGTERM (and Ctrl-C on a terminal sends SIGINT). Either must drain
          // and exit 0: systemd marks any other code as a failed unit on every stop and restart, and the old 130 also
          // printed an interactive "interrupting…" line into the journal.
          for (const signal of ['SIGTERM', 'SIGINT'] as const) {
            const stopped = yield* stoppedBy({ command: ['node', path.join(dist, 'notre.mjs')], env, cwd: work, signal })
            // A plugin's route reaches the bundle through the index the build embeds: a build that loses it answers something else.
            assert.strictEqual(stopped.deadLink.status, 404)
            assert.strictEqual(stopped.deadLink.headers['x-robots-tag'], 'noindex, nofollow, noarchive, nosnippet', 'the share-links plugin answers its route')
            assert.strictEqual(stopped.code, 0, `${signal} exits 0, got ${stopped.code}: ${stopped.stderr}`)
            assert.notInclude(stopped.stderr, 'interrupting', 'no Ctrl-C prompt when stdin is not a terminal')
            // 2026-12-07: a server that died with no line at all left the silent notre-live death unexplainable (a SIGKILL
            // cannot log, everything else can). The last thing a log keeps is how the server ended.
            assert.match(
              [...stopped.stdout, stopped.stderr].join('\n'),
              /^stopped http:\/\/127\.0\.0\.1:\d+ \(pid \d+\)$/mu,
              `${signal}: the log says the server stopped`,
            )
          }
        }),
      ).pipe(Effect.provide([NodeServices.layer, FetchHttpClient.layer])),
    // A rolldown build, a Bun compile (~80 MiB) and two server boots.
    180_000,
  )
})
