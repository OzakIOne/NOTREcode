import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Config, Console, Effect, Option } from 'effect'
import { makeWorkspaceWalk } from '../../../plugins/tools-core/src/walk.ts'

/** The first walk of a workspace, then the next ones, three times over with nothing kept in between. The user's global gitignore counts, as on a server. */
const program = Effect.gen(function* () {
  const root = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_BENCH_ROOT')))
  const home = Option.getOrElse(yield* Config.option(Config.String('HOME')), () => '')
  if (root === undefined) return yield* Effect.die('Set NOTRECODE_BENCH_ROOT to the workspace to walk, for example NOTRECODE_BENCH_ROOT=$PWD')
  for (let start = 0; start < 3; start++) {
    const { walk } = yield* makeWorkspaceWalk({ home: Effect.succeed(home) })
    const times: Array<string> = []
    for (let search = 0; search < 5; search++) {
      const began = yield* Clock.currentTimeMillis
      const { files } = yield* walk({ root, base: '', maxFiles: 100_000 })
      times.push(`${files.length} files ${(yield* Clock.currentTimeMillis) - began} ms`)
    }
    yield* Console.log(times.join(' | '))
  }
})

await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)))
