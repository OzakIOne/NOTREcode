import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Clock, Console, Context, Deferred, Duration, Effect, FileSystem, Layer, Option, Path, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'

/**
 * How long one-shot commands take on a used home, idle and behind a starting server (live pid, a port that accepts and
 * never answers, the database write lock held). Usage: `node bench/one-shot-behind-writer/main.ts [bundle] [runs]`,
 * where the bundle is what `node apps/cli/build.ts --no-binaries` wrote (default `apps/cli/dist/mao.mjs`).
 */
const commands = [['config', 'get', 'server.port'], ['doctor'], ['threads', 'list'], ['plugins', 'list'], ['accounts', 'list'], ['status']]

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const bundle = path.resolve(process.argv[2] ?? 'apps/cli/dist/mao.mjs')
  const runs = Number(process.argv[3] ?? 3)
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-bench-behind-writer-' })
  const home = path.join(scratch, 'home')
  const work = path.join(scratch, 'project')
  yield* fs.makeDirectory(home)
  yield* fs.makeDirectory(work)

  const mao = (args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [bundle, ...args], {
            cwd: work,
            env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: work, NOTRECODE_SHARED_SERVER: 'off', NO_COLOR: '1' },
            extendEnv: true,
            killSignal: 'SIGKILL',
          }),
        )
        yield* Effect.forkScoped(Stream.runDrain(child.stdout))
        yield* Effect.forkScoped(Stream.runDrain(child.stderr))
        const exit = yield* Effect.timeoutOption(child.exitCode, Duration.seconds(30))
        return { ms: (yield* Clock.currentTimeMillis) - started, code: Option.match(exit, { onNone: () => 'timeout', onSome: String }) }
      }),
    )
  const sample = (args: ReadonlyArray<string>) =>
    Effect.map(
      Effect.forEach(Array.from({ length: runs }), () => mao(args)),
      samples => {
        const sorted = samples.map(sample => sample.ms).toSorted((one, other) => one - other)
        return { median: sorted[Math.floor(sorted.length / 2)] ?? 0, codes: [...new Set(samples.map(sample => sample.code))].join('/') }
      },
    )

  yield* mao(['threads', 'new', 'Used home', '--json'])
  const idle = yield* Effect.forEach(commands, sample)

  const connections = yield* Ref.make(0)
  const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
  yield* server
    .run(() =>
      Effect.andThen(
        Ref.update(connections, count => count + 1),
        Effect.never,
      ),
    )
    .pipe(Effect.forkScoped)
  const port = server.address._tag === 'InetAddressV4' ? server.address.port : 0
  yield* fs.makeDirectory(path.join(home, 'servers'), { recursive: true })
  yield* fs.writeFileString(
    path.join(home, 'servers', 'served.json'),
    JSON.stringify({ schema: 2, pid: process.pid, url: `http://127.0.0.1:${port}`, startedAt: Date.now(), safe: false, safeHint: null }),
  )
  yield* fs.writeFileString(path.join(home, 'servers', 'serve.lock'), String(process.pid))
  const held = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const writer = Context.get(yield* Layer.build(SqliteClient.layer({ filename: path.join(home, 'data', 'maocode.sqlite') })), SqlClient.SqlClient)
  yield* writer
    .withTransaction(
      Effect.andThen(writer`CREATE TABLE IF NOT EXISTS bench_hold (x INTEGER)`, Effect.andThen(Deferred.succeed(held, undefined), Deferred.await(release))),
    )
    .pipe(Effect.forkScoped)
  yield* Deferred.await(held)
  const behind = yield* Effect.forEach(commands, sample)
  yield* Deferred.succeed(release, undefined)

  yield* Console.log(`| command | idle (median ms, exit) | behind a starting server (median ms, exit) |\n|---|---|---|`)
  for (const [index, args] of commands.entries())
    yield* Console.log(`| mao ${args.join(' ')} | ${idle[index]?.median} (${idle[index]?.codes}) | ${behind[index]?.median} (${behind[index]?.codes}) |`)
  yield* Console.log(`\nconnections to the starting server: ${yield* Ref.get(connections)} (runs per cell: ${runs})`)
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
