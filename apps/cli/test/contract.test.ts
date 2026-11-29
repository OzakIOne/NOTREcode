import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { pluginsForget, pluginsHistory, pluginsRevert } from '@maocode/plugin-host'
import { definePlugin } from '@maocode/kernel'
import { CommandSpec } from 'effect/cli'
import { Effect, Option, Schema, type Scope } from 'effect'
import { cliTree } from '../src/cli.ts'
import { commandGroups, commandTable, replCommands, visibleCommands } from '../src/command-table.ts'
import { contractsPlugin } from '../src/registry.ts'
import { runCliIn, runMainIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The registry the CLI lists, plus the plugin-host contracts (`plugins.*`), which `mao ops` deliberately does not import. */
const registeredIds = Effect.scoped(
  Effect.gen(function* () {
    const pluginHost = definePlugin({
      id: 'plugin-host-contracts',
      version: '0',
      operations: [pluginsHistory, pluginsRevert, pluginsForget],
      setup: Effect.succeed([]),
    })
    const kernel = yield* makeKernel([contractsPlugin, pluginHost])
    return new Set((yield* kernel.operations).map(operation => operation.id))
  }),
)

/** Every command path in the parsed tree (`threads list`, …), groups included, root excluded. */
const treePaths = (): ReadonlyArray<{ readonly path: string; readonly leaf: boolean }> => {
  const tree = cliTree.handWritten()
  const walk = (path: ReadonlyArray<string>): ReadonlyArray<{ readonly path: string; readonly leaf: boolean }> => {
    const spec = Option.getOrUndefined(CommandSpec.resolve(tree, ['mao', ...path]))
    if (spec === undefined) return []
    const here = path.length === 0 ? [] : [{ path: path.join(' '), leaf: spec.subcommands.length === 0 }]
    return [...here, ...spec.subcommands.flatMap(sub => walk([...path, sub.name]))]
  }
  return walk([])
}

const Envelope = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  ok: Schema.Literal(false),
  // `detail` is the cause as it arrived: the machine-readable failure keeps what the plain text leaves out.
  error: Schema.Struct({ code: Schema.String, message: Schema.String, hint: Schema.String, detail: Schema.optionalKey(Schema.String) }),
})

const decodeEnvelope = (text: string) => {
  const lines = text.trim().split('\n')
  assert.strictEqual(lines.length, 1, `exactly one envelope line on stderr: ${text}`)
  return Schema.decodeUnknownSync(Schema.fromJsonString(Envelope))(lines[0] ?? '')
}

describe('command table', () => {
  it.effect('every command in the table maps to registered operations or a documented local action', () =>
    Effect.gen(function* () {
      const registered = yield* registeredIds
      for (const entry of [...commandTable, ...replCommands.map(command => ({ path: `/${command.name}`, target: command.target }))]) {
        if (entry.target.kind === 'local') assert.isAbove(entry.target.action.length, 0, `${entry.path} documents its local action`)
        if (entry.target.kind === 'operations') {
          assert.isAbove(entry.target.operations.length, 0, entry.path)
          for (const id of entry.target.operations) assert.isTrue(registered.has(id), `${entry.path || 'mao'} calls ${id}, which no contract registers`)
        }
      }
    }),
  )

  it('the parsed command tree and the table agree in both directions', () => {
    const inTree = treePaths()
    const tablePaths = new Set(commandTable.map(entry => entry.path))
    for (const node of inTree)
      assert.isTrue(tablePaths.has(node.path) || (!node.leaf && commandGroups[node.path] !== undefined), `${node.path} is parsed but not in the command table`)
    const treeSet = new Set(inTree.map(node => node.path))
    for (const entry of commandTable)
      if (entry.path !== '' && entry.hidden !== true) assert.isTrue(treeSet.has(entry.path), `${entry.path} is in the table but not parsed`)
  })

  live(
    'every --scope value a command summary promises is one the parser accepts',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // A summary is what many people read instead of `--help`, so a vocabulary it invents (`reads` for `read`) is a
        // refusal waiting to happen. Only the table's own words are checked here, against the real parser.
        const promised = commandTable.flatMap(entry => {
          const listed = /--scope ([a-z]+(?:\|[a-z]+)+)/u.exec(entry.summary)
          return listed === null ? [] : [{ path: entry.path, values: (listed[1] ?? '').split('|') }]
        })
        assert.isAbove(promised.length, 0, 'the table prints its --scope vocabulary somewhere')
        for (const { path, values } of promised)
          for (const value of values) {
            // `--minutes 0` stops the command right after parsing (its bounds check), before any consent or relay work.
            const run = yield* runCliIn({ home: dirs.home, project: dirs.project, args: [...path.split(' '), '--scope', value, '--minutes', '0'] })
            assert.include(run.failure?.message ?? '', '--minutes must be between', `mao ${path} --scope ${value} reaches its own checks`)
          }
      }),
    // Six in-process CLI boots, each importing the command tree and booting the runtime once: the first one pays for the
    // module graph, the others reuse it.
    20_000,
  )

  live(
    "every visible command's --help ends with its --json shape, from the table",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        for (const entry of visibleCommands) {
          // The root's flags are under the full tree: `mao --help` is the tiered screen, which has no flags of its own.
          const args = entry.path === '' ? ['--help', '--all'] : [...entry.path.split(' '), '--help']
          const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args })
          assert.isTrue(result.success, `${entry.path} --help`)
          assert.include(result.stdout, `--json: ${entry.json}`, `mao ${entry.path} --help shows its JSON shape`)
        }
      }),
    // ~113 in-process `--help` calls: the first imports and boots the runtime to build the exposed manifest (1.4-2.2 s
    // under Node, more under Vite), each other one rebuilds the whole command tree (~22 ms median). 4.6-5.3 s alone at
    // load 18 on an M4, the same at edc99a4d; 10 s timed out under full-suite load.
    30_000,
  )
})

describe.concurrent('json contract and exit codes', () => {
  live('an unknown flag exits 2 with unknown_option; with --json the envelope is the only stderr line and stdout is empty', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const human = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['ops', '--bogus'] })
      assert.strictEqual(human.exitCode, 2)
      assert.match(human.stderr, /^error: .*--bogus/m)
      assert.match(human.stderr, /^hint: /m)
      const json = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['ops', '--bogus', '--json'] })
      assert.strictEqual(json.exitCode, 2)
      assert.strictEqual(json.stdout, '')
      assert.strictEqual(decodeEnvelope(json.stderr).error.code, 'unknown_option')
    }),
  )

  live(
    'an unknown command and a missing argument are usage errors (2)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const unknown = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['thraeds', '--json'] })
        assert.strictEqual(unknown.exitCode, 2)
        const envelope = decodeEnvelope(unknown.stderr)
        assert.strictEqual(envelope.error.code, 'unknown_command')
        assert.include(envelope.error.hint, 'threads')
        const missing = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['threads', 'new', '--json'] })
        assert.strictEqual(missing.exitCode, 2)
        assert.strictEqual(decodeEnvelope(missing.stderr).error.code, 'missing_required')
      }),
    // Two `main` runs (~0.3 s idle); under the full suite's six workers they reached 2.1 s.
    10_000,
  )

  live(
    'a failing ops run prints one envelope and exits 1 (operation), 2 (invalid input) or 4 (unknown target)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const invalid = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['ops', 'run', 'threads.create', '{"nope":1}', '--json'] })
        assert.strictEqual(invalid.exitCode, 2)
        assert.strictEqual(decodeEnvelope(invalid.stderr).error.code, 'invalid_value')
        const missingThread = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['ops', 'run', 'threads.get', '{"thread":"nope"}', '--json'] })
        assert.strictEqual(missingThread.exitCode, 4)
        assert.strictEqual(missingThread.stdout, '')
        assert.strictEqual(decodeEnvelope(missingThread.stderr).error.code, 'not_found')
        const unknownOperation = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['ops', 'run', 'nope.nothing', '--json'] })
        assert.strictEqual(unknownOperation.exitCode, 4)
        const human = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['threads', 'show', 'nope'] })
        assert.strictEqual(human.exitCode, 4)
        // One sentence a person can repeat back, one next step, and no tag in either line.
        assert.match(human.stderr, /^error: There is no such thread\.$/m)
        assert.match(human.stderr, /^hint: .*`mao threads list --all`/m, 'the next step names a command')
        assert.notInclude(human.stderr, 'ThreadNotFound', 'the tag stays out of the plain text')
        assert.include(decodeEnvelope(missingThread.stderr).error.detail ?? '', 'ThreadNotFound', 'the envelope keeps the cause')
      }),
    // Four `main` runs; measured alone at load 37: 3.7 s, so the flat 10 s still timed out in a full run.
    15_000,
  )

  live(
    'success with --json is the bare operation output, and --quiet drops human output only',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const created = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'new', 'json please', '--json'] })
        const thread = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ id: Schema.String, title: Schema.String })))(created.stdout)
        assert.strictEqual(thread.title, 'json please')
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list', '--json'] })
        const page = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String })), next: Schema.NullOr(Schema.String) })),
        )(listed.stdout)
        assert.deepStrictEqual(
          page.threads.map(each => each.id),
          [thread.id],
        )
        const quiet = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'list', '-q'] })
        assert.strictEqual(quiet.stdout, '')
        const status = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['status', '--json'] })
        const info = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ profile: Schema.String, home: Schema.String })))(status.stdout)
        assert.strictEqual(info.home, dirs.home)
      }),
    // Four in-process CLI boots (~0.7 s idle, 1.96 s in a green full run): measured alone at load 37, 4.4 s.
    15_000,
  )

  live('bare mao without a terminal prints the tiered help and exits 0', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const result = yield* runMainIn({ home: dirs.home, project: dirs.project, args: [] })
      assert.strictEqual(result.exitCode, 0)
      // The same screen `mao --help` prints: the everyday commands, the groups, and how to reach everything else.
      assert.include(result.stdout, 'EVERYDAY')
      assert.include(result.stdout, 'mao --help --all')
    }),
  )
})

describe.concurrent('ops', () => {
  live('describe prints the JSON Schema of input, output and error', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'describe', 'threads.create', '--json'] })
      const Described = Schema.Struct({
        id: Schema.Literal('threads.create'),
        kind: Schema.Literal('mutation'),
        input: Schema.Struct({
          $schema: Schema.String,
          type: Schema.Literal('object'),
          properties: Schema.Struct({ title: Schema.Struct({ type: Schema.Literal('string') }) }),
        }),
        output: Schema.Struct({ properties: Schema.Struct({ id: Schema.Struct({ type: Schema.Literal('string') }) }) }),
        error: Schema.Struct({}),
      })
      Schema.decodeUnknownSync(Schema.fromJsonString(Described))(result.stdout)
      const list = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'describe', 'threads.list', '--json'] })
      const listed = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            output: Schema.Struct({ properties: Schema.Struct({ threads: Schema.Struct({ type: Schema.Literal('array'), items: Schema.Unknown }) }) }),
          }),
        ),
      )(list.stdout)
      assert.isDefined(listed.output.properties.threads.items)
      const streaming = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'describe', 'runs.watch', '--json'] })
      assert.include(streaming.stdout, '"streaming": true')
    }),
  )

  live(
    'list filters by kind; run reads its input from stdin with -',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const streams = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'list', '--kind', 'subscription', '--json'] })
        const ids = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.Literal('subscription') }))))(
          streams.stdout,
        )
        assert.include(
          ids.map(each => each.id),
          'agent.events',
        )
        const piped = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'run', 'threads.create', '-'], stdin: '{"title":"from stdin"}' })
        assert.isTrue(piped.success, piped.output)
        assert.include(piped.stdout, '"title": "from stdin"')
        const flag = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['ops', 'run', 'threads.create', '--input', '-'],
          stdin: '{"title":"flag stdin"}',
        })
        assert.include(flag.stdout, '"title": "flag stdin"')
      }),
    // Three in-process registry runs, measured alone at load 37: 6.8 s.
    25_000,
  )

  live(
    'explain names the winning implementation of an operation in the live profile',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'explain', 'threads.list', '--json'] })
        assert.isTrue(result.success, result.output)
        const plan = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ operationId: Schema.String, impl: Schema.Struct({ winner: Schema.String }) })),
        )(result.stdout)
        assert.strictEqual(plan.operationId, 'threads.list')
        assert.include(plan.impl.winner, 'threads')
        const human = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['ops', 'explain', 'threads.list'] })
        assert.match(human.stdout, /^impl {4}threads/m)
      }),
    // Two boots of the live profile; measured alone at load 37: 9.4 s, already at the flat 10 s timeout.
    30_000,
  )
})

describe.concurrent('guide and context', () => {
  live(
    'guide prints chapters and the command table; an unknown chapter exits 4',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const overview = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['guide'] })
        assert.include(overview.stdout, 'mao -p "<prompt>"')
        const table = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['guide', 'commands', '--json'] })
        const entries = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ path: Schema.String, json: Schema.String, generated: Schema.optionalKey(Schema.Boolean) }))),
        )(table.stdout)
        assert.deepStrictEqual(
          entries.slice(0, visibleCommands.length).map(entry => entry.path),
          visibleCommands.map(entry => entry.path),
        )
        // Then one row per generated command (exposed operations no hand-written command overrides).
        assert.isTrue(entries.slice(visibleCommands.length).every(entry => entry.generated === true))
        assert.include(
          entries.map(entry => entry.path),
          'triggers create',
        )
        const runs = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['guide', 'commands', 'runs'] })
        assert.include(runs.stdout, 'mao runs reject')
        assert.include(runs.stdout, 'calls: runs.reject')
        const missing = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['guide', 'nope'] })
        assert.strictEqual(missing.exitCode, 4)
      }),
    // Three command-table runs, measured alone at load 37: 4.2 s.
    15_000,
  )

  live(
    'MAO_THREAD_ID is the default thread and status shows the context variables',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const created = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'new', 'from the env', '--json'] })
        const thread = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ id: Schema.String })))(created.stdout)
        const shown = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'show'], env: { MAO_THREAD_ID: thread.id } })
        assert.isTrue(shown.success, shown.output)
        assert.include(shown.stdout, 'from the env')
        const status = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['status'], env: { MAO_THREAD_ID: thread.id } })
        assert.include(status.stdout, `MAO_THREAD_ID ${thread.id}`)
      }),
    // Three CLI runs, measured alone at load 37: 3.1 s.
    15_000,
  )
})

describe.concurrent('threads search, export, import, fork', () => {
  live(
    'an exported thread imports as a new thread, a fork records its source, and search finds both',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const Id = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
        const created = Schema.decodeUnknownSync(Id)(
          (yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'new', 'zebra migration', '--json'] })).stdout,
        )
        const exported = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'export', created.id] })
        assert.include(exported.stdout, '"format": "maocode.threads.export"')
        const imported = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'import', '-', '--json'], stdin: exported.stdout })
        assert.isTrue(imported.success, imported.output)
        assert.notStrictEqual(Schema.decodeUnknownSync(Id)(imported.stdout).id, created.id)
        const forked = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'fork', created.id, '--json'] })
        assert.include(forked.stdout, `"threadId": "${created.id}"`)
        const found = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'search', 'zebra', '--json'] })
        const hits = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ hits: Schema.Array(Schema.Unknown) })))(found.stdout).hits
        assert.isAtLeast(hits.length, 3)
        const bad = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['threads', 'import', '-'], stdin: '{"nope":1}' })
        assert.strictEqual(bad.exitCode, 2)
      }),
    // Six CLI boots; measured alone at load 37: 7.2 s.
    30_000,
  )
})
