import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Schema } from 'effect'

/** A fresh SQLite file for the whole test; kernels built in the test share it. */
export const database = Layer.unwrap(
  Effect.map(
    Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'self-improve-' })),
    directory => SqlitePlatform.node({ filename: `${directory}/self-improve.db` }),
  ),
).pipe(Layer.provide(NodeServices.layer))

export const inThread = (thread: string, kind: 'human' | 'agent' | 'mcp' | 'automation' = 'agent'): Invocation => ({
  participant: kind === 'human' ? { id: 'alice', kind } : { id: kind === 'agent' ? 'coder' : kind, kind, onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: { thread },
  correlationId: `test-${thread}`,
})

class DemoFailure extends Schema.TaggedError<DemoFailure>()('DemoFailure', { message: Schema.String, hint: Schema.String }) {}

class DemoNotFound extends Schema.TaggedError<DemoNotFound>()('DemoNotFound', { thread: Schema.String }) {}

/** A lookup that misses: a probe the CLI and the backlog make (`workspaces.get`), not friction. */
export const demoLookup = defineOperation({
  id: 'demo.lookup',
  kind: 'query',
  description: 'Finds nothing.',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
  error: DemoNotFound,
})

/** The same miss from a mutation: there it is friction (a run, a review or an item the caller expected). */
export const demoClaim = defineOperation({
  id: 'demo.claim',
  kind: 'mutation',
  description: 'Claims nothing. Runs only when the user asked.',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
  error: DemoNotFound,
})

export const demoFlaky = defineOperation({
  id: 'demo.flaky',
  kind: 'mutation',
  description: 'Fails when asked to. Runs only when the user asked.',
  input: Schema.Struct({ fail: Schema.Boolean, waitMs: Schema.optionalKey(Schema.Int) }),
  output: Schema.Struct({ ok: Schema.Boolean }),
  error: DemoFailure,
})

/** One operation that fails on demand and can take simulated time, so collectors have something to observe. */
export const demoPlugin = definePlugin({
  id: 'demo',
  version: '1.0.0',
  operations: [demoFlaky, demoLookup, demoClaim],
  setup: Effect.succeed([
    contribute(demoLookup).impl({ name: 'demo', run: input => Effect.fail(new DemoNotFound({ thread: input.thread })) }),
    contribute(demoClaim).impl({ name: 'demo', run: input => Effect.fail(new DemoNotFound({ thread: input.thread })) }),
    contribute(demoFlaky).impl({
      name: 'demo',
      run: input => {
        const answer = Effect.gen(function* () {
          if (input.fail) return yield* new DemoFailure({ message: 'disk /tmp/x1234 is full', hint: 'free space and retry' })

          return { ok: true }
        })
        return input.waitMs === undefined ? answer : Effect.delay(answer, input.waitMs)
      },
    }),
  ]),
})
