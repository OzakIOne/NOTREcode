/**
 * Test worker: one NOTREcode server in a process of its own, on the home its options name. It reads one JSON command per
 * stdin line and prints one JSON event per line, and stays up until it is stopped, as `notre daemon` does beside `notre
 * serve`. The system test holds its start of a turn at a chosen point, and SIGKILLs it there.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { runsStart } from '@notrecode/runs'
import { runsDrive } from '@notrecode/runs/contracts'
import type { RuntimeServices } from '@notrecode/runtime'
import { messagesSend } from '@notrecode/threads/contracts'
import { Console, Effect, Queue, Schema, Stdio, Stream } from 'effect'
import { session } from './harness.ts'

/** What `serverProcess` passes as the one argument. */
export const TurnServerOptions = Schema.Struct({
  home: Schema.String,
  workspace: Schema.String,
  fakeCli: Schema.String,
  fakeCopilot: Schema.String,
  fakeOpencode: Schema.String,
  fakePi: Schema.String,
  fakeAntigravity: Schema.String,
  fakeVibe: Schema.String,
  protocolCli: Schema.String,
  claudeBinary: Schema.String,
  runs: Schema.optionalKey(
    Schema.Struct({
      lease: Schema.Number,
      heartbeat: Schema.Number,
      timerPollInterval: Schema.Number,
      hungCallAfterMillis: Schema.optionalKey(Schema.Number),
    }),
  ),
  /**
   * Plugins this server appends to its boot, by the file of the module that builds each: a case cannot hand a plugin
   * value to a process, so its fixture builds itself from it. `session` runs the module's default export on these options.
   */
  plugins: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What every CLI this server loads takes, beside the sessions every case here runs on. */
  runtimeOptions: Schema.optionalKey(Schema.Struct({ quotaResume: Schema.optionalKey(Schema.Boolean) })),
})

/**
 * What a module named in `plugins` exports: one plugin, built from the options this server was given, which name its home
 * and workspace. It is appended to the boot, so it can fill an account, a plan or a route the case needs instead.
 */
export type TurnServerPluginModule = (options: typeof TurnServerOptions.Type) => Plugin<RuntimeServices>

/**
 * `ask` starts a turn for the thread: `holdAt: start` stops before the first `runs.start` until `go`, `holdAt: drive` once
 * the turn is in the journal and before it is driven, for good. `holdPost` stops it `before` or `after` it stores the
 * message whose parts contain `text`, until `go`: it then goes on as a server that was stalled, up to the `holdPost` that
 * `go` names. `hold` sets a `holdPost` for a turn this server takes over, and answers `ready`.
 */
const HoldPost = Schema.Struct({ text: Schema.String, at: Schema.Literals(['before', 'after']) })

export const TurnServerCommand = Schema.Union([
  Schema.TaggedStruct('ask', {
    threadId: Schema.String,
    wait: Schema.Boolean,
    holdAt: Schema.optionalKey(Schema.Literals(['start', 'drive'])),
    holdPost: Schema.optionalKey(HoldPost),
  }),
  Schema.TaggedStruct('hold', { holdPost: HoldPost }),
  Schema.TaggedStruct('go', { holdPost: Schema.optionalKey(HoldPost) }),
])

/** What it prints: `ready` once it serves, `held` when a hold is reached, `left` when it drives a turn no more, `answer` when the turn it asked for answered. */
export const TurnServerEvent = Schema.Struct({
  turnServer: Schema.Literal(true),
  type: Schema.Literals(['ready', 'held', 'left', 'answer']),
  runId: Schema.optionalKey(Schema.String),
  started: Schema.optionalKey(Schema.Boolean),
})

const emit = (event: Omit<typeof TurnServerEvent.Type, 'turnServer'>) => Console.log(JSON.stringify({ turnServer: true, ...event }))

const serve = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const [raw] = yield* stdio.args
  const options = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TurnServerOptions))(raw)
  const go = yield* Queue.unbounded<void>()
  let holdAt: 'start' | 'drive' | undefined
  let holdPost: typeof HoldPost.Type | undefined
  const holding = definePlugin({
    id: 'test-holds-start',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsStart).around({
        name: 'held',
        wrap: next => input =>
          Effect.gen(function* () {
            if (input.kind !== 'agent.external.claude-code') return yield* next(input)
            if (holdAt === 'start') {
              holdAt = undefined
              yield* emit({ type: 'held' })
              yield* Queue.take(go)
            }
            if (holdAt === 'drive' && input.deferDrive !== true) {
              yield* emit({ type: 'held' })
              return yield* Effect.never
            }

            return yield* next(input)
          }),
      }),
      contribute(messagesSend).around({
        name: 'held-post',
        wrap: next => input =>
          Effect.gen(function* () {
            const held = holdPost !== undefined && JSON.stringify(input.parts).includes(holdPost.text) ? holdPost.at : undefined
            if (held === undefined) return yield* next(input)
            holdPost = undefined
            const stored = held === 'after' ? yield* next(input) : undefined
            yield* emit({ type: 'held' })
            yield* Queue.take(go)

            return stored ?? (yield* next(input))
          }),
      }),
      contribute(runsDrive).around({
        name: 'left',
        wrap: next => input => next(input).pipe(Effect.ensuring(emit({ type: 'left', runId: input.runId }))),
      }),
    ]),
  })
  const { runs, plugins: modules, runtimeOptions, ...paths } = options
  const extra = yield* Effect.forEach(modules ?? [], (module): Effect.Effect<Plugin<RuntimeServices>> =>
    Effect.promise(async () => {
      // A module the case wrote, whose default export builds the plugin from the server it is booting.
      const loaded: { readonly default: TurnServerPluginModule } = await import(module)

      return loaded.default(options)
    }),
  )
  yield* session(
    {
      ...paths,
      mode: 'claude',
      keepers: true,
      runtimeOptions: { claudeSessions: true, ...runtimeOptions },
      plugins: [holding, ...extra],
      ...(runs === undefined ? {} : { runs }),
    },
    Effect.gen(function* () {
      const kernel = yield* Kernel
      yield* emit({ type: 'ready' })
      yield* stdio.stdin.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.mapEffect(line => Schema.decodeUnknownEffect(Schema.fromJsonString(TurnServerCommand))(line)),
        Stream.runForEach(command =>
          Effect.gen(function* () {
            holdPost = command.holdPost
            if (command._tag === 'hold') return yield* emit({ type: 'ready' })
            if (command._tag === 'go') return yield* Effect.asVoid(Queue.offer(go, undefined))
            holdAt = command.holdAt
            yield* Effect.forkChild(
              Effect.flatMap(kernel.invoke(agentRun, { threadId: command.threadId, agent: 'claude-code', wait: command.wait }), run =>
                emit({ type: 'answer', runId: run.runId, started: run.started }),
              ),
            )
          }),
        ),
      )
      yield* Effect.never
    }),
  )
})

if (import.meta.main) serve.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
