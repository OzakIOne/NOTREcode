import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { connect, connectLocal } from '../../packages/sdk/src/index.ts'
// The stream carries `Delivery` values, so reading `_tag` on the wrapper matches nothing: the same helper `stream-turn.ts`
// uses, which is what an earlier version of this bench lacked when it printed `received: 0` for every run.
import { deliveredTag } from './stream-turn.ts'

/**
 * The fan-out bench: one scripted run streaming its events to N remote subscribers of the same `agent.events` stream,
 * through the transport a browser or a TUI uses (`server` profile, WebSocket subscribers), so the cost of one more
 * watcher shows. Run it with one subscriber count per invocation (`--subscribers 1` then `20`), pinned
 * (`taskset -c 8-11 node bench/steady-state/stream-fanout.ts --subscribers 20 --runs 5`) and compare medians: it never
 * asserts on time, and wall time on a shared machine is noisy, so record the load average with it.
 *
 *   node bench/steady-state/stream-fanout.ts [--subscribers 20] [--steps 40] [--deltas 50] [--runs 5]
 */

class StreamFanoutFailed extends Schema.TaggedError<StreamFanoutFailed>()('StreamFanoutFailed', { message: Schema.String, hint: Schema.String }) {}

interface Options {
  readonly subscribers: number
  readonly steps: number
  readonly deltas: number
  readonly runs: number
}

const parse = (args: ReadonlyArray<string>): Options => {
  const value = (flag: string, fallback: number) => {
    const index = args.indexOf(flag)
    const parsed = Number(index === -1 ? undefined : args[index + 1])
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
  }
  return { subscribers: value('--subscribers', 20), steps: value('--steps', 40), deltas: value('--deltas', 50), runs: value('--runs', 5) }
}

const stepOf = (options: Options, last: boolean) => {
  const text = Array.from({ length: options.deltas }, (_, index) => `w${index} `)
  const usage = { inputTokens: 100, outputTokens: options.deltas }
  return last ? { text, usage } : { text, toolCalls: [{ name: 'memory_search', params: { query: 'bench' } }], usage }
}

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const failed = (what: string, error: string) =>
  new StreamFanoutFailed({ message: `${what}: ${error}`, hint: 'Run `node bench/steady-state/stream-fanout.ts --runs 1` to see the failure.' })

/** The installation the bench serves: one token, the agent loop and the events every client watches. */
const installation = {
  server: {
    port: 0,
    tokens: [{ token: 'secret:BENCH', participant: { id: 'bench', kind: 'human' } }],
    expose: ['@default', 'agent.run', 'agent.events'],
  },
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const options = parse(yield* (yield* Stdio.Stdio).args)
  const root = yield* fs.makeTempDirectory({ prefix: 'maocode-stream-fanout-' })
  const home = path.join(root, 'home')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(installation))
  // One script per run: the scripted provider consumes the next step per model call and has nothing left past the end.
  const script = Array.from({ length: options.runs }, () =>
    Array.from({ length: options.steps }, (_, step) => stepOf(options, step === options.steps - 1)),
  ).flat()
  const host = connectLocal({
    home,
    project: null,
    profile: 'server',
    env: { NOTRECODE_SECRET_BENCH: 'bench-token' },
    capabilities: ['models', 'agent-loop', 'memory'],
    scripted: script,
  })
  /** What one subscriber should have received: every delta of every step of the run it watched. */
  const expected = options.steps * options.deltas
  const rows: Array<{ readonly ms: number; readonly received: number; readonly expected: number; readonly lagged: number }> = []

  yield* Effect.ensuring(
    Effect.gen(function* () {
      const info = yield* Effect.tryPromise({ try: () => host.call('runtime.info', {}), catch: error => failed('runtime.info', String(error)) })
      const address = info.server
      if (address === null) return yield* failed('runtime.info', 'the server profile bound no transport')
      const clients = yield* Effect.forEach(
        Array.from({ length: options.subscribers }, () => undefined),
        () => Effect.tryPromise({ try: () => connect(address.wsUrl, { token: 'bench-token' }), catch: error => failed('connect', String(error)) }),
      )
      yield* Effect.addFinalizer(() => Effect.promise(() => Promise.all(clients.map(client => client.close()))).pipe(Effect.ignore))
      for (let run = 0; run < options.runs; run++) {
        const thread = yield* Effect.tryPromise({
          try: () => host.threads.create({ title: `fanout ${run}` }),
          catch: error => failed('threads.create', String(error)),
        })
        let received = 0
        let lagged = 0
        const controller = new AbortController()
        const subscribers = clients.map(async client => {
          for await (const element of client.stream('agent.events', { threadId: thread.id })) {
            if (controller.signal.aborted) return
            const tag = deliveredTag(element)
            if (tag === 'Lagged') lagged++
            else if (tag === 'TextDelta') received++
          }
        })
        const started = performance.now()
        const result = yield* Effect.tryPromise({ try: () => host.chat(thread.id, `fanout run ${run}`), catch: error => failed(`run ${run}`, String(error)) })
        if (result.state !== 'completed') return yield* failed(`run ${run}`, `ended ${result.state}`)
        const ms = performance.now() - started
        controller.abort()
        void Promise.allSettled(subscribers)
        rows.push({ ms: Math.round(ms), received, expected: expected * options.subscribers, lagged })
      }
    }),
    Effect.promise(() => host.close()).pipe(Effect.ignore),
  )
  yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)
  const load = yield* fs.readFileString('/proc/loadavg').pipe(
    Effect.map(text => text.trim().split(' ').slice(0, 3).join(' ')),
    Effect.orElseSucceed(() => 'unknown'),
  )
  yield* Console.log(
    JSON.stringify({
      row: 'FANOUT1',
      subscribers: options.subscribers,
      steps: options.steps,
      deltas: options.deltas,
      runs: rows,
      medianMs: median(rows.map(row => row.ms)),
      load,
    }),
  )
  yield* Console.error(
    `stream fanout · ${options.subscribers} subscribers × ${options.steps} model calls × ${options.deltas} deltas · median ${median(rows.map(row => row.ms))} ms (${rows.map(row => row.ms).join(', ')}) · deltas received ${rows.map(row => `${row.received}/${row.expected}`).join(', ')}${rows.some(row => row.lagged > 0) ? ` · lagged ${rows.map(row => row.lagged).join(', ')}` : ''} · load ${load}`,
  )
})

await Effect.runPromise(
  program.pipe(
    Effect.scoped,
    Effect.catchTag('StreamFanoutFailed', error => Console.error(`${error.message}\n${error.hint}`)),
    Effect.provide(NodeServices.layer),
  ),
)
