import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { checkout } from '@notrecode/cli-testing/checkout'
import { ChildProcess } from 'effect/process'
import { Effect, FileSystem, Path, Schema, type Scope, Stream } from 'effect'

/**
 * K29, plans/17 DC6: a turn on a thread with one reference attached both plans with `todos.write` and follows the note it
 * was given. The command here is the real one — `apps/cli/src/main.ts` on a scratch home, with `NOTRECODE_SCRIPTED_MODEL`
 * standing in for the model (a real provider: same decoding, usage and spans) — so the evidence is the operation journal
 * of the turn, not something the test wrote into a transcript.
 *
 * What this proves and what it cannot: the mechanics are real (the attached reference reaches the prompt, `tools.search`
 * exposes `todos.write`, the read lands under the reference path, `fs.edit` changes the fixture, the plan is recorded
 * twice) and the model's choices are not — the scripted turns are this test's own decisions. DC6 also asks for a model
 * that decides then, so it stays open until an authorized live run of the same two-step task is recorded; see
 * `artifacts/dogfood-k29.md`.
 */

const noteFixture = new URL('./fixtures/reference-task/api-note.md', import.meta.url)

/** The project file the turn must bring in line with the note: `retries` is not a field the partner API accepts. */
const clientFixture = `export const createOrder = (sku: string, quantity: number) => ({
  body: { sku, quantity, retries: 3 },
})
`

/**
 * The turns the scripted provider answers with, in call order: find the plan tool (every exposed operation is deferred
 * behind `tools.search`), record the plan, read the note, read the fixture, edit the fixture, close the plan, answer.
 * Each tool call names an operation the kernel really invokes, so the streamed events below are its journal.
 */
const turns = [
  { toolCalls: [{ name: 'tools_search', params: { query: "record the thread's plan todos" } }] },
  {
    toolCalls: [
      {
        name: 'todos_write',
        params: {
          todos: [
            { content: 'Read the attached API note', status: 'in_progress' },
            { content: 'Make client.ts obey it', status: 'pending' },
          ],
        },
      },
    ],
  },
  { toolCalls: [{ name: 'fs_read', params: { path: 'reference/api-note.md' } }] },
  { toolCalls: [{ name: 'fs_read', params: { path: 'client.ts' } }] },
  { toolCalls: [{ name: 'fs_edit', params: { path: 'client.ts', edits: [{ old: 'retries: 3', new: 'retry_count: 3' }] } }] },
  {
    toolCalls: [
      {
        name: 'todos_write',
        params: {
          todos: [
            { content: 'Read the attached API note', status: 'completed' },
            { content: 'Make client.ts obey it', status: 'completed' },
          ],
        },
      },
    ],
  },
  { text: ['Renamed `retries` to `retry_count` in client.ts, as the attached API note requires.'] },
]

const Thread = Schema.Struct({ id: Schema.String })
const ReferenceList = Schema.Struct({
  references: Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String })),
  attached: Schema.Array(Schema.String),
})
/** The one instruction document the attachment contributes, by id: its text is in `system`. */
const Context = Schema.Struct({ system: Schema.String, instructions: Schema.Array(Schema.String) })
const Plan = Schema.Struct({
  label: Schema.String,
  writes: Schema.Number,
  steps: Schema.Array(Schema.Struct({ content: Schema.String, status: Schema.String })),
})
/** One `--output-format stream-json` line, the fields of the three kinds this test reads. */
const Event = Schema.Struct({
  type: Schema.String,
  operationId: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Struct({ path: Schema.optionalKey(Schema.String) })),
  state: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
})

const json =
  <A>(schema: Schema.Codec<A>) =>
  (text: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)

interface Dirs {
  readonly home: string
  readonly project: string
}

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

/** One `notre` process on the scratch home, exactly as a person or a script runs it: its stdout, stderr and exit code. */
const notre = (dirs: Dirs, args: ReadonlyArray<string>, extra: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { cliMain: entry } = yield* checkout
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* ChildProcess.make(process.execPath, [entry, ...args], {
          cwd: dirs.project,
          env: { NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_OPEN: '0', NO_COLOR: '1', ...extra },
          extendEnv: true,
          stdin: 'ignore',
          killSignal: 'SIGTERM',
          forceKillAfter: '10 seconds',
        })
        const [stdout, stderr] = yield* Effect.all(
          [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.stderr.pipe(Stream.decodeText(), Stream.mkString)],
          { concurrency: 'unbounded' },
        )
        const code = yield* child.exitCode

        return { stdout, stderr, code: Number(code) } satisfies Ran
      }),
    )
  })

/** A command that must succeed: its stderr is the failure a broken boot or a refused operation prints. */
const ok = (ran: Ran) => (ran.code === 0 ? Effect.succeed(ran) : Effect.die(new Error(`notre exited ${String(ran.code)}:\n${ran.stderr}${ran.stdout}`)))

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-k29-' })
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(path.join(project, 'reference'), { recursive: true })
  const note = yield* fs.readFileString(yield* path.fromFileUrl(noteFixture))
  yield* fs.writeFileString(path.join(project, 'reference', 'api-note.md'), note)
  yield* fs.writeFileString(path.join(project, 'client.ts'), clientFixture)
  const script = path.join(root, 'turns.json')
  yield* fs.writeFileString(script, JSON.stringify(turns))

  return { root, home, project, note, script, path, fs }
})

/** Every test runs a real process graph (a CLI, SQLite files) on the real platform. */
const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

describe('a reference task on the real CLI', () => {
  live(
    'plans with todos.write, reads the attached note and edits the fixture to obey it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const { path, fs } = dirs
        const home = { home: dirs.home, project: dirs.project }
        const scripted = { NOTRECODE_SCRIPTED_MODEL: dirs.script }

        // The note is a saved reference attached to the thread the turn runs on; nothing in the prompt below names its path.
        yield* ok(yield* notre(home, ['plugins', 'enable', 'references', '--json']))
        yield* ok(
          yield* notre(home, ['references', 'save', 'api-note', path.join(dirs.project, 'reference'), '--description', 'the partner API note', '--json']),
        )
        const thread = yield* json(Thread)((yield* ok(yield* notre(home, ['threads', 'new', 'obey the API note', '--json']))).stdout)
        yield* ok(yield* notre(home, ['references', 'attach', 'api-note', '--thread', thread.id, '--json']))
        const listed = yield* json(ReferenceList)((yield* ok(yield* notre(home, ['references', 'list', '--thread', thread.id, '--json']))).stdout)
        assert.deepStrictEqual(listed.attached, ['api-note'], 'the note is attached to the thread the turn runs on')
        const reference = listed.references[0]
        if (reference === undefined) return yield* Effect.die(new Error('references.list returned no saved reference'))
        // The path the read below must land under, taken from the attachment rather than written into the test twice.
        const referenceNote = `${path.relative(dirs.project, reference.path)}/api-note.md`

        // The attachment seam, before the turn: the prompt carries the note's absolute path and never the note's text. On the
        // turn's own model: a context is drawn for a model, and this home has no other.
        const context = yield* json(Context)(
          (yield* ok(yield* notre(home, ['ops', 'run', 'agent.context', JSON.stringify({ threadId: thread.id }), '--json'], scripted))).stdout,
        )
        assert.include(context.instructions, `notrecode:references/${thread.id}`, 'the reference document is in the thread’s instructions')
        assert.include(context.system, `- api-note: ${reference.path} — the partner API note`, 'the agent finds the note by the path it was attached with')
        assert.notInclude(context.system, 'retry_count', 'the prompt names where to read, not what the note says')

        const ran = yield* ok(
          yield* notre(
            home,
            ['-p', '-r', thread.id, 'Follow the attached API note when writing request bodies.', '--yes', '--output-format', 'stream-json'],
            scripted,
          ),
        )
        const events = yield* Effect.forEach(
          ran.stdout.split('\n').filter(line => line.trim() !== ''),
          line => json(Event)(line),
        )
        const result = events.filter(event => event.type === 'result').at(-1)
        assert.strictEqual(result?.state, 'completed', `the turn completed:\n${ran.stdout}`)

        // The operation journal of the turn: every tool call the kernel ran, in the order it ran them.
        const calls = events.filter(event => event.type === 'tool_call')
        assert.deepStrictEqual(
          calls.map(call => call.operationId),
          ['tools.search', 'todos.write', 'fs.read', 'fs.read', 'fs.edit', 'todos.write'],
          'the deferred plan tool is found, then the plan, the note, the fixture and the edit run, then the plan closes',
        )
        // Every result the turn reported is a success. The headless printer repeats the results it already streamed
        // when an approval resumes the run (four of them here, all `false`), so this counts failures rather than results.
        assert.deepStrictEqual(
          events.filter(event => event.type === 'tool_result' && event.is_error !== false),
          [],
          'no tool call failed',
        )
        const reads = calls.filter(call => call.operationId === 'fs.read')
        assert.deepStrictEqual(
          reads.map(read => read.input?.path),
          [referenceNote, 'client.ts'],
          'the note is read under the attached reference’s own path, never from a copy the test wrote elsewhere',
        )

        // The plan, as a person reads it on the thread.
        const plan = yield* json(Plan)((yield* ok(yield* notre(home, ['todos', 'get', '--thread', thread.id, '--json']))).stdout)
        assert.strictEqual(plan.writes, 2, 'two writes: the plan opened and closed')
        assert.strictEqual(plan.label, '2 of 2 done')
        assert.deepStrictEqual(
          plan.steps.map(step => [step.content, step.status]),
          [
            ['Read the attached API note', 'completed'],
            ['Make client.ts obey it', 'completed'],
          ],
        )

        // The diff, and the read-only policy the attachment promised.
        const edited = yield* fs.readFileString(path.join(dirs.project, 'client.ts'))
        assert.include(edited, 'retry_count: 3')
        assert.notInclude(edited, 'retries: 3')
        assert.strictEqual(yield* fs.readFileString(path.join(reference.path, 'api-note.md')), dirs.note, 'the reference is untouched')
      }),
    // Nine boots of the real CLI on a scratch home, each loading the capability graph; ~0.4 s each warm, several seconds
    // for the first on a loaded runner. The test waits on each process's exit, never on a clock.
    180_000,
  )
})
