import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { recordOutput, runCliIn, scratch, startCli } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * A plugin that stands in for the peer probe while this test runs (`plans/04-federation-multiplayer.md`, batch T): the runs plugin
 * ships the contract, but a scratch installation pairs no server and holds no share, so the only way to prove what
 * `mao status` renders for a live answer is to answer for it.
 *
 * It wraps `runs.elsewhere` (no impl of its own, so the built-in contract and its errors stay the runs plugin's) and
 * writes every input it was called with to `NOTRECODE_ELSEWHERE_RECORD`, one JSON object per line: that file is what proves
 * the default call sends `{}` and `--probe` sends `{probe: true}`. `NOTRECODE_ELSEWHERE_FIXTURE` picks what it holds:
 * `quiet` answers every peer and reports no active run, `places` pairs servers and machines and answers per place in
 * `probes`, and `unwired` takes `probe` and still answers from its own records, which is a scan nobody ran.
 */
const fixtureFiles = {
  'maocode.plugin.json': JSON.stringify({
    id: 'elsewhere-fixture',
    name: 'Elsewhere fixture',
    description: 'Answers `runs.elsewhere` from a fixture, so a status probe can be checked without a peer.',
    version: '1.0.0',
    entry: 'src/elsewhere.ts',
  }),
  'src/elsewhere.ts': `import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Config, Effect, FileSystem, Option, Schema } from 'effect'

const runsElsewhere = defineOperation({
  id: 'runs.elsewhere',
  kind: 'query',
  description: 'The fixture that answers for the runs plugin while a status probe is checked.',
  input: Schema.Struct({ probe: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Unknown,
})

/** One thread another installation holds: the fields the Elsewhere block reads, and the cache's own. */
const Thread = Schema.Struct({
  owner: Schema.String,
  threadId: Schema.String,
  title: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
})

const at = 1_764_000_000_000

const share = { owner: 'peer-a', threadId: 'th-shared', title: 'Fix the flaky test', state: 'running', updatedAt: at }
const live = { owner: 'peer-a', threadId: 'th-live', title: 'Run the migration', state: 'waitingApproval', updatedAt: at }

/**
 * The places this installation pairs and the machines it coordinates, with what one check answered about each: a running
 * server, an idle peer, a peer that did not answer and one that refused, each keyed by the id the report's own rows use
 * (\`server:<name>\`, \`machine:<peerId>\`). Nothing runs in a thread here, so the check found places and no work.
 */
const places = {
  servers: [{ name: 'linux' }],
  machines: [
    { peerId: 'peer-a', kind: 'worker', machineId: 'machine-a' },
    { peerId: 'peer-b', kind: 'worker', machineId: 'machine-b' },
    { peerId: 'peer-c', kind: 'server', machineId: 'machine-c' },
  ],
  workers: [],
  shared: [],
  team: null,
  runs: [],
  probes: {
    'server:linux': { state: 'running' },
    'machine:peer-a': { state: 'idle' },
    'machine:peer-b': { state: 'unreachable', hint: 'timed out after 2 s' },
    'machine:peer-c': { state: 'refused', hint: 'run mao harness trust' },
  },
  unreachable: [],
}

const report = (options: { readonly probe: boolean; readonly mode: string | undefined }) => {
  if (options.mode === 'places')
    return options.probe
      ? places
      : { servers: places.servers, machines: places.machines, workers: [], shared: [], team: null, runs: null, unreachable: [] }
  // A plugin that takes \`probe\` and still answers from its own records: no scan happened, and the report says so.
  if (options.mode === 'unwired') return { servers: [], machines: [], workers: [], shared: [], team: null, runs: null, unreachable: [] }
  return {
    servers: [{ name: 'linux' }],
    machines: [],
    workers: [],
    // A cached share arrives without asking anyone; what runs elsewhere only arrives after a probe answers.
    shared: [share],
    team: null,
    runs: options.probe ? (options.mode === 'quiet' ? [] : [live]) : null,
    unreachable: options.probe && options.mode !== 'quiet' ? [{ name: 'peer-b', reason: 'timed out after 2 s' }] : [],
  }
}

/** One line per call, so the test reads the inputs the command really sent, in order. */
const append = (file: string, line: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const current = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
    yield* fs.writeFileString(file, current + line + '\\n')
  })

export default definePlugin({
  id: 'elsewhere-fixture',
  version: '1.0.0',
  setup: Effect.gen(function* () {
    const record = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_ELSEWHERE_RECORD')))
    const mode = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_ELSEWHERE_FIXTURE')))
    return [
      contribute(runsElsewhere).around({
        name: 'fixture',
        wrap: () => input =>
          Effect.gen(function* () {
            const probe = input.probe === true
            if (record !== undefined) yield* append(record, JSON.stringify(probe ? { probe: true } : {}))
            return report({ probe, mode })
          }),
      }),
    ]
  }),
})
`,
}

describe('mao status --probe', () => {
  live(
    'status requests a live probe only when asked and renders partial results',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        // Beside the scratch home, which its finalizer removes: the install reads this source, and the plugin copies the
        // shims it resolves `@maocode/kernel` and `effect` through next to the installed file.
        const root = dirs.root
        const source = path.join(root, 'fixture')
        for (const [name, text] of Object.entries(fixtureFiles)) {
          yield* fs.makeDirectory(path.dirname(path.join(source, name)), { recursive: true })
          yield* fs.writeFileString(path.join(source, name), text)
        }
        const record = path.join(root, 'probe.jsonl')
        // The one token the server accepts and the operations it serves, before the install writes its own section: a
        // second write here would drop the plugin's enabled flag and the probe would never reach the fixture.
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({
            server: {
              tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }],
              expose: ['@default', '@admin', '@ui'],
            },
          }),
        )
        const env = { NOTRECODE_SECRET_ME: 'me-token', NOTRECODE_ELSEWHERE_RECORD: record }
        const mao = (args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
          runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...env, ...extra } })
        const installed = yield* mao(['plugins', 'install', source, '--grant', 'trusted'])
        assert.isTrue(installed.success, installed.output)

        /** Every input the fixture saw so far, in the order the calls arrived. */
        const sent = Effect.map(fs.readFileString(record).pipe(Effect.orElseSucceed(() => '')), text => text.split('\n').filter(line => line !== ''))

        // Nothing was asked: the call carries `{}`, so an installation that cannot scan its peers pays no scan for simply
        // printing its screen.
        const alone = yield* mao(['status'])
        assert.isTrue(alone.success, alone.output)
        assert.deepStrictEqual(yield* sent, ['{}'])
        assert.match(alone.stdout, /^Elsewhere$/mu)
        // The cached share is a place this installation holds; nothing claims what runs there.
        assert.match(alone.stdout, /^ {2}shared “Fix the flaky test” running · peer-a · mao threads remote list$/mu)
        assert.match(alone.stdout, /^ {2}not probed: cached places only · mao status --probe$/mu)
        assert.notInclude(alone.stdout, 'unreachable')
        assert.notInclude(alone.stdout, 'probe unavailable')
        // "Nothing runs here" keeps meaning exactly here, and the line names the check nobody ran.
        assert.match(alone.stdout, /^· nothing runs here · elsewhere not checked \(mao servers list, mao harness peers\)$/mu)

        // Asked: the flag travels as `{probe: true}` and the screen shows what answered and what did not, each with the
        // command that shows more of it.
        const probed = yield* mao(['status', '--probe'])
        assert.isTrue(probed.success, probed.output)
        assert.deepStrictEqual(yield* sent, ['{}', '{"probe":true}'])
        assert.match(probed.stdout, /^ {2}live “Run the migration” waiting for you · peer-a · mao threads remote list$/mu)
        assert.match(probed.stdout, /^ {2}unreachable peer-b: timed out after 2 s · mao harness peers$/mu)
        assert.notInclude(probed.stdout, 'not probed')
        assert.match(probed.stdout, /^· nothing runs here$/mu)

        // An installation pointed at its own server asks the same question there: the probe is a fact about the
        // installation, not about this shell.
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        const url = yield* server.nextLine
        yield* Effect.addFinalizer(() => Effect.asVoid(server.stop))

        const remote = yield* mao(['status', '--remote-url', url])
        assert.isTrue(remote.success, remote.output)
        assert.deepStrictEqual(yield* sent, ['{}', '{"probe":true}', '{}'], remote.output)
        assert.match(remote.stdout, /^ {2}shared “Fix the flaky test” running · peer-a · mao threads remote list$/mu)

        const remoteProbe = yield* mao(['status', '--probe', '--remote-url', url])
        assert.isTrue(remoteProbe.success, remoteProbe.output)
        assert.deepStrictEqual(yield* sent, ['{}', '{"probe":true}', '{}', '{"probe":true}'])
        assert.match(remoteProbe.stdout, /^ {2}live “Run the migration” waiting for you · peer-a · mao threads remote list$/mu)
        assert.match(remoteProbe.stdout, /^ {2}unreachable peer-b: timed out after 2 s · mao harness peers$/mu)
        // `--json` is the operation's own answer, unchanged and without a line of the block: a script never parses text.
        const json = yield* mao(['status', '--probe', '--json'])
        assert.isTrue(json.success, json.output)
        const answer: unknown = JSON.parse(json.stdout)
        const elsewhere = Schema.is(Schema.Struct({ elsewhere: Schema.Json }))(answer) ? answer.elsewhere : undefined
        assert.deepStrictEqual(elsewhere, {
          servers: [{ name: 'linux' }],
          machines: [],
          workers: [],
          shared: [{ owner: 'peer-a', threadId: 'th-shared', title: 'Fix the flaky test', state: 'running', updatedAt: 1_764_000_000_000 }],
          team: null,
          runs: [{ owner: 'peer-a', threadId: 'th-live', title: 'Run the migration', state: 'waitingApproval', updatedAt: 1_764_000_000_000 }],
          unreachable: [{ name: 'peer-b', reason: 'timed out after 2 s' }],
        })
        assert.notInclude(json.stdout, 'Elsewhere')
        assert.notInclude(json.stdout, 'nothing runs here')

        // Every peer answered and none of them runs something: that is a different answer from "not checked" and from
        // "somebody did not answer", and the block says which one it is.
        const quiet = yield* mao(['status', '--probe'], { NOTRECODE_ELSEWHERE_FIXTURE: 'quiet' })
        assert.isTrue(quiet.success, quiet.output)
        assert.match(quiet.stdout, /^ {2}no active runs reported elsewhere$/mu)
        assert.notInclude(quiet.stdout, 'unreachable')
        assert.notInclude(quiet.stdout, 'probe unavailable')
      }),
    180_000,
  )

  live(
    'status renders the current probes map: each place once, with its answer or the hint that unblocks it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const source = path.join(dirs.root, 'fixture')
        for (const [name, text] of Object.entries(fixtureFiles)) {
          yield* fs.makeDirectory(path.dirname(path.join(source, name)), { recursive: true })
          yield* fs.writeFileString(path.join(source, name), text)
        }
        // Written before the install, like every case here: a second write would drop the plugin's enabled flag.
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({
            server: {
              tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }],
              expose: ['@default', '@admin', '@ui'],
            },
          }),
        )
        const env = { NOTRECODE_SECRET_ME: 'me-token', NOTRECODE_ELSEWHERE_FIXTURE: 'places' }
        const mao = (args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
          runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...env, ...extra } })
        const installed = yield* mao(['plugins', 'install', source, '--grant', 'trusted'])
        assert.isTrue(installed.success, installed.output)

        /** How often a word appears: a place named twice is a place a person has to reconcile with itself. */
        const count = (text: string, word: string) => text.split(word).length - 1

        // Nothing asked: the places this installation knows and the command that shows more of each, with no state word,
        // because nothing answered for them.
        const cached = yield* mao(['status'])
        assert.isTrue(cached.success, cached.output)
        assert.match(cached.stdout, /^ {2}server linux · mao servers list$/mu)
        assert.match(cached.stdout, /^ {2}machine peer-a \(worker\) · mao harness peers$/mu)
        assert.match(cached.stdout, /^ {2}not probed: cached places only · mao status --probe$/mu)
        assert.notInclude(cached.stdout, 'idle')

        // Asked: each row is that place's own answer — running and idle are answers, and a refusal or a host that stayed
        // silent says so with the hint that unblocks it, once.
        const probed = yield* mao(['status', '--probe'])
        assert.isTrue(probed.success, probed.output)
        assert.match(probed.stdout, /^ {2}server linux running · mao servers list$/mu)
        assert.match(probed.stdout, /^ {2}machine peer-a \(worker\) idle · mao harness peers$/mu)
        assert.match(probed.stdout, /^ {2}machine peer-b \(worker\) unreachable: timed out after 2 s · mao harness peers$/mu)
        assert.match(probed.stdout, /^ {2}machine peer-c \(server\) refused: run mao harness trust · mao harness peers$/mu)
        for (const name of ['linux', 'peer-a', 'peer-b', 'peer-c']) assert.strictEqual(count(probed.stdout, name), 1, probed.stdout)
        // A check that says a server runs something never ends by saying nobody reported work.
        assert.notInclude(probed.stdout, 'no active runs reported elsewhere')
        assert.notInclude(probed.stdout, 'not probed')

        // An installation whose plugin takes `probe` and still answers from its own records: no scan ran, so the block
        // names that instead of reading a local answer as an answer from every peer.
        const unwired = yield* mao(['status', '--probe'], { NOTRECODE_ELSEWHERE_FIXTURE: 'unwired' })
        assert.isTrue(unwired.success, unwired.output)
        assert.match(unwired.stdout, /^ {2}probe unavailable: no live scan \(mao ops describe runs.elsewhere\)$/mu)
        assert.notInclude(unwired.stdout, 'no active runs reported elsewhere')
        assert.notInclude(unwired.stdout, 'elsewhere not checked')

        // An installation pointed at its own server asks the same question there: the probe is a fact about the
        // installation, not about this shell.
        const server = yield* startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'], env })
        const url = yield* server.nextLine
        yield* Effect.addFinalizer(() => Effect.asVoid(server.stop))

        const remote = yield* mao(['status', '--remote-url', url])
        assert.isTrue(remote.success, remote.output)
        assert.match(remote.stdout, /^ {2}machine peer-b \(worker\) · mao harness peers$/mu)
        const remoteProbe = yield* mao(['status', '--probe', '--remote-url', url])
        assert.isTrue(remoteProbe.success, remoteProbe.output)
        assert.match(remoteProbe.stdout, /^ {2}machine peer-b \(worker\) unreachable: timed out after 2 s · mao harness peers$/mu)
        yield* recordOutput({
          name: 'status-elsewhere-probe',
          command: 'mao status',
          // The four answers a person compares: the places this installation knows, what asking them said, an
          // installation whose plugin scans nothing, and the same screen asked of a server.
          text: `${cached.stdout}\n$ mao status --probe\n${probed.stdout}\n$ mao status --probe   # a plugin that takes probe and answers from its own records\n${unwired.stdout}\n$ mao status --remote-url <url>\n${remote.stdout}\n$ mao status --probe --remote-url <url>\n${remoteProbe.stdout}\n# The rows are the fixture’s (status-elsewhere-probe.test.ts answers for runs.elsewhere): \`probes\` is keyed by the\n# place id each row prints — \`server:<name>\`, \`machine:<peerId>\`, \`shared:<owner>:<threadId>\` — so a row can only\n# report the answer to a check that place really got.\n`,
          replace: [
            [dirs.home, '<home>'],
            [dirs.project, '<project>'],
            [url, '<url>'],
          ],
        })

        // `--json` is the operation's own answer, the probes map included, and not one line of the block.
        const json = yield* mao(['status', '--probe', '--json'])
        assert.isTrue(json.success, json.output)
        const answer: unknown = JSON.parse(json.stdout)
        const elsewhere = Schema.is(Schema.Struct({ elsewhere: Schema.Struct({ probes: Schema.Json, runs: Schema.Json, unreachable: Schema.Json }) }))(answer)
          ? answer.elsewhere
          : undefined
        assert.deepStrictEqual(elsewhere?.probes, {
          'server:linux': { state: 'running' },
          'machine:peer-a': { state: 'idle' },
          'machine:peer-b': { state: 'unreachable', hint: 'timed out after 2 s' },
          'machine:peer-c': { state: 'refused', hint: 'run mao harness trust' },
        })
        assert.deepStrictEqual(elsewhere?.runs, [])
        assert.deepStrictEqual(elsewhere?.unreachable, [])
        assert.notInclude(json.stdout, 'Elsewhere')
      }),
    180_000,
  )

  live(
    'an installation whose probe answers from its own records says what it found, not that the peers are quiet',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        // The real runs plugin: since 57dbbbe74 `runs.elsewhere` with `probe` checks every share this installation holds
        // (none on a scratch home) for the owner, so the answer is an empty list: a check that found nothing, which the
        // screen must not draw as "not checked" nor as an unavailable probe.
        const probed = yield* mao(['status', '--probe'])
        assert.isTrue(probed.success, probed.output)
        assert.match(probed.stdout, /^· nothing runs here$/mu)
        assert.match(probed.stdout, /^Elsewhere$/mu)
        assert.match(probed.stdout, /^ {2}no active runs reported elsewhere$/mu)
        assert.notInclude(probed.stdout, 'elsewhere not checked')
        assert.notInclude(probed.stdout, 'probe unavailable')

        const answer: unknown = JSON.parse((yield* mao(['status', '--probe', '--json'])).stdout)
        const elsewhere = Schema.is(Schema.Struct({ elsewhere: Schema.Struct({ runs: Schema.Json, unreachable: Schema.Json }) }))(answer)
          ? answer.elsewhere
          : undefined
        // The probe ran here: the wire says so with an empty list, which is not the `null` of a check nobody made.
        assert.deepStrictEqual(elsewhere?.runs, [])
        assert.deepStrictEqual(elsewhere?.unreachable, [])
      }),
    40_000,
  )
})
