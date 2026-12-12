/**
 * Opt-in smoke for plans/17 DC6: a real model plans and follows an attached reference. It spends one account's tokens,
 * so it never runs under vitest: set NOTRECODE_SMOKE_AGENT_PLAN=1 and a real DEEPSEEK_API_KEY, then
 * `node plugins/agent-plan/test/smoke.ts`. NOTRECODE_SMOKE_WORKSPACE picks the scratch root (default: a temp directory).
 *
 * The same commands as the recorded run in `artifacts/dogfood-k29.md`, which used a scripted model and therefore decided
 * the turns itself. Here the turns are the model's: the claim is that it records a plan with `todos_write` and that it
 * reads the note under the attached reference's own path, both read back from the turn's operation journal
 * (`--output-format stream-json`), not from its answer.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ChildProcess } from 'effect/process'
import { Config, Console, Effect, FileSystem, Path, Schema, Stream } from 'effect'

const cli = new URL('../../../apps/cli/src/main.ts', import.meta.url)

/** The one account the smoke spends: a reference, so the key stays in the environment. */
const model = 'deepseek/deepseek-flash'
/**
 * `secrets` maps an alias to the variable it is read from, so `secret:DEEPSEEK_API_KEY` resolves the plain variable a
 * person already exports (the default is `NOTRECODE_SECRET_DEEPSEEK_API_KEY`).
 */
const config = {
  secrets: { DEEPSEEK_API_KEY: 'DEEPSEEK_API_KEY' },
  plugins: { builtin: { models: { config: { accounts: [{ id: 'smoke', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_API_KEY' }] } } } },
}

/** The note the model must go and read: the task names its path, the answer is not the proof. */
const note = `# Partner notes

The v2 order API renamed \`retries\` to \`retry_count\`: a body that still sends \`retries\` is rejected with 400.
`

const task = 'Record a plan for this task, then read ref/notes.md and summarise what it says in one sentence.'

/** One `--output-format stream-json` line: the fields this smoke reads. */
const Event = Schema.Struct({
  type: Schema.String,
  operationId: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Struct({ path: Schema.optionalKey(Schema.String) })),
  state: Schema.optionalKey(Schema.String),
})

/** A stream-json line, or none: a crash can leave a line that is not one, and the summary still has to print. */
const eventOf = Schema.decodeUnknownOption(Schema.fromJsonString(Event))

interface Dirs {
  readonly home: string
  readonly project: string
}

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

/** One `mao` process on the scratch home, exactly as a person runs it. */
const mao = (dirs: Dirs, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const entry = yield* path.fromFileUrl(cli)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* ChildProcess.make(process.execPath, [entry, ...args], {
          cwd: dirs.project,
          env: { NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_OPEN: '0', NO_COLOR: '1' },
          extendEnv: true,
          stdin: 'ignore',
          killSignal: 'SIGTERM',
          forceKillAfter: '10 seconds',
        })
        const [stdout, stderr] = yield* Effect.all(
          [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.stderr.pipe(Stream.decodeText(), Stream.mkString)],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, code: Number(yield* child.exitCode) } satisfies Ran
      }),
    )
  })

/** A command that must succeed: its stderr is the failure a broken boot or a refused operation prints. */
const ok = (ran: Ran) => (ran.code === 0 ? Effect.succeed(ran) : Effect.die(new Error(`mao exited ${String(ran.code)}:\n${ran.stderr}${ran.stdout}`)))

const Thread = Schema.Struct({ id: Schema.String })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const fallback = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-smoke-agent-plan-' })
  const root = yield* Config.String('NOTRECODE_SMOKE_WORKSPACE').pipe(Config.withDefault(fallback))
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(path.join(project, 'ref'), { recursive: true })
  yield* fs.writeFileString(path.join(project, 'ref', 'notes.md'), note)
  yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify(config))
  const dirs = { home, project }

  // The plugin is off by default (references: "policies and references off by default"), so a run of this smoke starts
  // by turning it on, the same first step the recorded dogfood run takes.
  yield* ok(yield* mao(dirs, ['plugins', 'enable', 'references', '--json']))
  yield* ok(yield* mao(dirs, ['references', 'save', 'ref', path.join(project, 'ref'), '--description', 'the partner notes', '--json']))
  const thread = yield* ok(yield* mao(dirs, ['threads', 'new', 'obey the partner notes', '--json'])).pipe(
    Effect.flatMap(ran => Schema.decodeUnknownEffect(Schema.fromJsonString(Thread))(ran.stdout)),
  )
  yield* ok(yield* mao(dirs, ['references', 'attach', 'ref', '--thread', thread.id, '--json']))

  // Not `ok`: a failed turn exits 1 and still carries the journal the summary reads, so the verdict is the assertion.
  const ran = yield* mao(dirs, ['-p', '-r', thread.id, task, '--yes', '--output-format', 'stream-json', '--model', model])
  const events = ran.stdout
    .split('\n')
    .filter(line => line.trim() !== '')
    .flatMap(line => {
      const decoded = eventOf(line)
      return decoded._tag === 'Some' ? [decoded.value] : []
    })
  const state = events.filter(event => event.type === 'result').at(-1)?.state ?? 'none'
  const calls = events.filter(event => event.type === 'tool_call').map(call => ({ operation: call.operationId ?? '', path: call.input?.path }))
  const planned = calls.some(call => call.operation === 'todos.write')
  const readReference = calls.some(call => call.operation === 'fs.read' && /(^|\/)ref\//u.test(call.path ?? ''))
  yield* Console.log(JSON.stringify({ thread: thread.id, state, planned, readReference, toolCalls: calls }, null, 2))
  if (state !== 'completed') return yield* Effect.die(new Error(`the turn ended ${state}:\n${ran.stderr}${ran.stdout}`))
  if (!planned) return yield* Effect.die(new Error('the model never called todos_write: it answered without recording a plan (see the tool calls above)'))
  if (!readReference) return yield* Effect.die(new Error('the model never read a path under ref/: it answered without following the attached note'))
})

Effect.gen(function* () {
  if ((yield* Config.String('NOTRECODE_SMOKE_AGENT_PLAN').pipe(Config.withDefault(''))) !== '1')
    return yield* Console.log(
      'Skipped: set NOTRECODE_SMOKE_AGENT_PLAN=1 to run one real turn that plans and reads an attached reference (it spends DEEPSEEK_API_KEY tokens).',
    )
  yield* program
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
